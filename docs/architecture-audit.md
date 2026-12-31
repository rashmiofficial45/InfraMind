# InfraMind Architecture & Production Performance Audit

> **Audit date:** 2026-12-30  
> **Repository branch:** `codex/chat-visual-refresh` (base commit `950b232`, `v3.1.3`)  
> **Live production image inspected (read-only):** `inframind-app:3.1.3-files-pro-20261230` (`healthy`, `restarts=0`)  
> **Production URL:** `https://inframind.rashmiranjanparija.in/`  
> **Scope:** Read-only code, config, documentation, evaluation, bundle, and Oracle Cloud VPS resource inspection. No application code, containers, services, or deployments were modified. No credentials, private document contents, or environment variable values are included.

---

## 1. Executive Summary & Challenging Assumptions

InfraMind is **already much better engineered than a typical self-hosted RAG demo**. It uses deterministic TypeScript/regex planning and calculations before touching the LLM, verifies citations via exact character offsets and cryptographically salted placeholders, physically separates personal (`SpaceFile`/`SpaceChunk`) and team (`Document`/`Chunk`) collections, runs an external-store `useSyncExternalStore` + RAF-coalesced streaming renderer in `Copilot`, enforces a 400 KiB gzipped bundle budget, and achieves **sub-200 ms** answers on deterministic paths.

However, **five core assumptions do not match reality**, and they explain almost every production bottleneck:

1. **Assumption: "The bottleneck is Node.js, MongoDB, or lack of Redis/BullMQ."**  
   **Reality:** The primary bottleneck is **CPU-bound local LLM inference on a 2-core ARM64 VPS shared with 8 other containers**. Live cgroup telemetry shows `inframind-ollama-1` is throttled in **80.9% of all scheduling periods** (`1,482,567 / 1,832,141` periods; `68,130 s` cumulative throttle time) while holding **5.705 GiB / 6.5 GiB (87.8%)** RAM with **0 B host swap**. Adding Redis, BullMQ, or microservices would *increase* RAM pressure on an already constrained 11 GiB host without speeding up Qwen 3.5 4B prompt evaluation.
2. **Assumption: "InfraMind uses a vector database or RRF hybrid search everywhere."**  
   **Reality:** There is **no vector database, no Atlas Vector Search, and no MongoDB text index**. Embeddings are stored as plain `[Number]` arrays inside MongoDB documents and scanned linearly into Node.js on every query (`server/retrieval.ts:41-102`). Core `rank()` (`server/rag.ts:227-228`) uses a **weighted linear sum** (`0.8 * semantic + 0.2 * keyword`), not RRF. RRF (`1/(12+i)`) is only layered on top inside `hierarchy()` (`server/document-tree.ts:74-92`) for private spaces with `strategy === 'hybrid'`.
3. **Assumption: "Grounded RAG streams LLM tokens live."**  
   **Reality:** Grounded RAG never generates freeform prose. The LLM only returns up to 8 integer line IDs in JSON (`maxSelections = 8`, `server/grounding.ts:461-464`), which are **completely buffered** into `proposal` (`server/workflows.ts:570-573`), validated against source excerpts, rendered, and then emitted in `\n\n`-delimited SSE chunks inside `finish()`. Only `generalChat` streams live tokens from Ollama (`server/workflows.ts:399-404`).
4. **Assumption: "InfraMind uses Clerk's backend SDK and a single canonical Compose override."**  
   **Reality:** The backend has **no `@clerk/express` or `@clerk/backend`**; it verifies Clerk JWTs directly with `jose` (`server/clerk.ts:2`). Meanwhile, production runs an untracked override (`deploy/compose.oracle-4b-optimized.yaml`) where live `ollama ps` shows `UNTIL Forever`, drifting from the repo's `deploy/compose.oracle-4b.yaml:8` (`KEEP_ALIVE: 2m`) and `server/config.ts:53` (`'1m'`).
5. **Assumption: "Horizontal scaling is close."**  
   **Reality:** The app is explicitly **single-process by design**: the `Ollama` lane lock (`server/ollama.ts:69-128`), `spaceWrites` mutex (`server/spaces.ts:11-27`), `express-rate-limit` `MemoryStore`, and startup `reconcileDocuments()` (`server/knowledge.ts:121-140`) all break if a second replica starts.

---

## 2. Verified Technology Stack

| Layer | Assumed | Verified in Repository / Live VPS | Source |
| --- | --- | --- | --- |
| Frontend | React + TypeScript | React `19.1.0`, TypeScript `5.8.3`, Vite `6.3.5`, Tailwind `4.3.5` (`motion ^15.0.1` installed but unused) | `package.json:19-59` |
| Backend | Node.js + Express | Node `>=22` (`node:22-bookworm-slim`), Express `^5.1.0`, Zod `^4.6.7`, `tsx` | `package.json:6,24,42`, `Dockerfile:1` |
| Database | MongoDB | MongoDB `8.0` (`mongo:8.0`), Mongoose `^9.13.6`, `--wiredTigerCacheSizeGB 0.25` (Oracle) / `1` (base) | `package.json:29`, `compose.yaml:48-49`, `deploy/compose.oracle-4b.yaml:12` |
| LLM / Embed | Ollama + Qwen 3.5 4B | `ollama/ollama:0.40.21`; `qwen3.5:4b-q4_K_M` (`3.7 GB` RAM, `ctx 4096`, `100% CPU`) + `qwen3-embedding:0.6b` (`1.2 GB` RAM, `ctx 4096`, `100% CPU`) | `compose.yaml:65`, live `ollama ps` |
| Retrieval | Hybrid semantic + keyword | Brute-force cosine similarity in Node.js over MongoDB cursor + regex tokenization; linear weighted score (`rank()`); RRF fusion only in `hierarchy()` for private hybrid spaces | `server/rag.ts:195-236`, `server/document-tree.ts:38-168` |
| Streaming | SSE | SSE on `/api/chat` and `/api/demo/chat` (`X-Accel-Buffering: no`); NDJSON progress streaming on personal file upload (`Accept: application/x-ndjson`) | `server/workflows.ts:285-296`, `server/knowledge.ts:292-302` |
| PDF / OCR | PDF parsing & embedding | `unpdf ^3.0.0` (`{ useWasm: false }`) + custom layout/table reconstruction; optional `pdftoppm` + `tesseract` OCR (`runtime-ocr` target only, 4 pages / 45 s budget) | `server/document-index.ts:63`, `server/pdf-layout.ts`, `server/pdf-ocr.ts:5-7`, `Dockerfile:22-28` |
| Auth | Clerk | Frontend `@clerk/react ^6.22.1`; backend verifies RS256 JWTs via `jose ^6.3.1` JWKS (`role: 'guest'`); team auth uses `scrypt` + 12 h SHA-256 cookie sessions | `package.json:20,26`, `server/clerk.ts:2-52`, `server/auth.ts:18-104` |
| Infra / Proxy | Docker Compose + OCI | Oracle Cloud ARM64 (`aarch64`, 2× Neoverse-N1, 11 GiB RAM, 0 B swap, 96 G disk); Docker Compose; Caddy reverse proxy example | `deploy/Caddyfile.example`, live VPS inspection |
| Queue / Cache | Unspecified | In-process `Ollama` lane lock (`chat`/`files`/`both`), per-space `Promise` chain mutex, `Retrieval.samples` cache, `articleCache` (16/120 s), `guestPlaces` (16/300 s). **No Redis/BullMQ.** | `server/ollama.ts:69-128`, `server/spaces.ts:11-28`, `server/research.ts:60-97` |

---

## 3. Current Architecture Diagram

```mermaid
flowchart TB
  subgraph Client["Browser (React 19 + Vite, 354 KB gz total)"]
    Landing["Landing + ExploreDemo<br/>(no RAF coalescing on demo)"]
    Shell["WorkspaceShell (pinned panes)<br/>Copilot (useSyncExternalStore + RAF)<br/>Files (NDJSON upload)"]
    ClerkSDK["@clerk/react (lazy 24 KB gz)"]
    RichText["rich-text chunk (142.6 KB gz)<br/>remark + rehype-katex + mdast-to-md"]
  end

  subgraph VPS["Oracle Cloud VPS — ARM64 Neoverse-N1 (2 vCPU, 11 GiB RAM, 0 B Swap, 75% Disk)"]
    Caddy["Reverse Proxy (Caddy)"]

    subgraph App["inframind-app-1 (node:22-slim, 102 MiB / 640 MiB)"]
      Auth["Auth Middleware<br/>jose Clerk JWKS (guest) | scrypt cookie (team)"]
      Queue["In-process Lane Lock (Ollama)<br/>'chat' (1) + 'files' (1) or 'both' (excl.)<br/>AI_QUEUE_LIMIT=4 (base) / 1 (oracle)"]
      Ingest["Ingestion Pipeline<br/>multer (5 MB RAM) → unpdf (useWasm:false)<br/>→ remark AST → batches of 8"]
      RAG["RAG Pipeline (sync on event loop)<br/>planDocumentQuestion (regex)<br/>→ cursor scan all chunks → cosine()<br/>→ rank() / hierarchy() → fast-paths<br/>→ JSON line-ID prompt (buffered)"]
      SSE["SSE Writer (drain-aware)"]
    end

    subgraph Mongo["inframind-mongo-1 (mongo:8.0, 174 MiB / 768 MiB, WT 0.25 GB)"]
      Cols["Document / SpaceFile (5 MB sourceBytes inline)<br/>Chunk / SpaceChunk (raw [Number] embeddings)<br/>Incident / Conversation (unbounded turns[])<br/>Session (TTL) / Operation (30d TTL)"]
    end

    subgraph Ollama["inframind-ollama-1 (0.40.21, 5.71 GiB / 6.5 GiB, 80.9% CPU throttled)"]
      Qwen["qwen3.5:4b-q4_K_M<br/>3.7 GB, ctx 4096, UNTIL Forever"]
      Embed["qwen3-embedding:0.6b<br/>1.2 GB, ctx 4096, UNTIL Forever"]
    end

    Neighbors["8 Co-tenant Containers<br/>study-atlas (4) · ranote (1) · wordpress (3, NO mem limit)"]
  end

  Landing -->|"POST /api/demo/chat (SSE)"| Caddy
  Shell -->|"Bearer JWT / Cookie"| Caddy
  ClerkSDK -.->|"JWKS fetch"| Auth
  Shell --> RichText
  Caddy --> Auth
  Auth --> Queue
  Auth --> Ingest
  Queue --> RAG
  Ingest -->|"POST /api/embed (batch 8)"| Ollama
  Ingest -->|"sourceBytes + chunks"| Mongo
  RAG -->|"cursor scan up to 5k/12k chunks"| Mongo
  RAG -->|"POST /api/embed (uncached query)"| Ollama
  RAG -->|"POST /api/chat (line IDs JSON, buffered)"| Ollama
  RAG --> SSE
```

---

## 4. Complete End-to-End Request Lifecycles

### A. Authentication
1. **Route gating** (`server/app.ts:89-93`): `GET /api/sign-in` → `USE /api/demo` (unauthenticated) → `clerkAuth` + `visitorBoundary` (if Clerk configured) → `USE /api/auth` → `requireAccount`.
2. **Clerk visitor** (`server/clerk.ts:30-72`): Extracts `Bearer <jwt>`, verifies RS256 signature via `jose` `createRemoteJWKSet` + `jwtVerify` (`exp`, `iat`, `sub`, `sid`, `azp`, `sts !== 'pending'`, origin allowlist). Derives deterministic 24-hex `_id = sha256(issuer + '/' + sub).slice(0, 24)` with `role: 'guest'`. `visitorBoundary` strictly allowlists personal-space, conversation, health, retrieve (with `spaceId`), and chat (without `incidentId`) endpoints; everything else returns `403`.
3. **Team cookie session** (`server/auth.ts:18-104`): `POST /api/auth/login` (8 req / 10 min) hashes with `scrypt` (16 B salt, 64 B key, always runs even for missing users to resist timing attacks), rotates previous session digest, stores SHA-256 digest in `Session` (12 h TTL), sets `HttpOnly; SameSite=Strict; Secure` (when `PUBLIC_ORIGIN` is set) cookie `inframind_session`.
4. **Client isolation** (`client/src/api.ts:29-44`): When Clerk installs `bearer`, all non-demo calls attach `Authorization: Bearer` with `credentials: 'omit'` so a missing token can never fall back to a team cookie.
5. **TOCTOU guard** (`server/knowledge.ts:314-318, 358, 421`): Authentication and space ownership are re-verified *inside* the `ai.exclusive` lock before mutating files or running reindex.

### B. Document Upload, PDF Extraction, Chunking, Embedding & Indexing
1. **Client queue** (`client/src/space-upload.tsx:14-131`): Validates `.pdf,.md,.txt,.csv,.log,.json` (1 B–5 MiB), uploads sequentially with `Accept: application/x-ndjson`, retries HTTP `429` once after `Retry-After`.
2. **HTTP ingress** (`server/knowledge.ts:289-332`): `canWrite` → `writes` throttle (20/min) → `multer.memoryStorage()` (5 MB limit). Enters `ai.exclusive(..., signal, personal ? 'files' : 'both')`.
3. **Dedup & quota** (`server/knowledge.ts:207-230`): SHA-256 `sourceDigest`, duplicate check on `status: 'ready'`, owner quota aggregation (`$binarySize: '$sourceBytes' <= 250 MB`), passage budget check (`<= 12,000` personal / `<= 5,000` team).
4. **PDF extraction** (`server/document-index.ts:50-97`, `server/pdf-layout.ts:436-497`): `unpdf` `getDocumentProxy(bytes, { useWasm: false })` (max 750 pages, 3 M chars, 12 k chunks). Per page: `getTextContent()` → baseline row grouping → `getOperatorList()` for table rules/checkboxes → Markdown table/column/code/list reconstruction. `page.cleanup()` runs in `finally`.
5. **OCR fallback** (`server/pdf-ocr.ts:1-69`): Only when `PDF_OCR_ENABLED === '1'`. Triggers on textless/folio-only pages; hard budget `4` pages, `18 s`/page, `45 s`/doc. Spawns `pdftoppm` (`-scale-to 1800 -gray`, max 3.3 MB stdout) piped into `tesseract` (`OMP_THREAD_LIMIT=1`, max 160 KB stdout) with `SIGKILL` on abort/overflow.
6. **Chunking** (`server/document-tree.ts:6-36`, `server/rag.ts:127-166`): Carries heading `path[]` across pages into `section` metadata (max 240 chars). Budgets: `1600` chars / `180` words, 30-word overlap for prose; AST-aware row/header repetition for Markdown tables and fenced code blocks.
7. **Embedding & write** (`server/knowledge.ts:172-276`): Batches of **8** chunks sent to `POST /api/embed` (`truncate: false`, validates finite non-zero consistent dims). Supports resume checkpoints for paused personal uploads (verifying saved chunks in cursor order). Persists `sourceBytes` inline in MongoDB and atomically flips `status: 'indexing' → 'ready'`.
8. **Blue/green reindex** (`server/knowledge.ts:352-415`): Writes new chunks under a new `revision` UUID while readers stay on `activeRevision`, swaps atomically, then deletes retired chunks.

### C. Query Preprocessing, Retrieval, Reranking, Inference, Validation, SSE & Rendering
1. **Preprocessing & planning** (`server/workflows.ts:299-316, 447-455`, `server/chat-plan.ts:7-139`): 100% deterministic regex/heuristics (`contextualQuery`, `roleFollowUp`, `questionComponents`, `presentationFor`). Zero LLM calls.
2. **Admission** (`server/workflows.ts:698-699`): Direct public lookups and clarifications bypass the queue; all other `/chat` calls take lane `'chat'` in `ai.exclusive`.
3. **Embedding & retrieval** (`server/retrieval.ts:117-231`):
   - Batches `[query, ...components]` into one `POST /api/embed` call (**no query embedding cache**).
   - Team/demo: loads all `ready` docs + up to `5,000` chunks (with raw `embedding` arrays) via cursor (`batchSize: 96`), plus up to `50` resolved incidents (lazily embedding missing/stale ones in batches of 8).
   - Personal space: embeds first, then streams up to `12,000` chunks, computes `measuredCosine()` inline, and drops raw embedding arrays per batch.
4. **Scoring & reranking** (`server/rag.ts:195-236`, `server/document-tree.ts:38-168`):
   - `rank()` tokenizes every chunk with Unicode regex, applies `semanticFloor: 0.5` / `keywordFloor: 0.3`, computes weighted linear sum `semantic * 0.8 + keyword * 0.2`.
   - Private hybrid spaces additionally run `hierarchy()` adding RRF-like `1/(12+i)`, doc/section max boosts, acronym alias bridge, quoted-phrase retry, and neighbor boosts.
5. **Deterministic fast-paths** (`server/workflows.ts:438-563`): Short-circuits before the LLM when matched: public lookup, clarification, quarter coverage guard, deterministic table/count/statement/quantity/duration math (`table-facts.ts`, `derived.ts`, `quantities.ts`, `calculation.ts`), exact evidence packets (`exactPassages`, `compactFacts`, `eventDate`, `definition`, `statusQuote`), disagreement arbitration, `fieldCoverage`, and `directComponentLines`.
6. **Prompt construction & LLM inference** (`server/workflows.ts:564-575`, `server/grounding.ts:346-505`, `server/ollama.ts:216-233`): Only if no fast-path matched. Formats up to `48` candidate lines (each up to `1600` chars) with JSON schema `lineFormat` (`maxSelections = 8`). Calls Ollama `/api/chat` with `stream: true`, `think: false`, `temperature: 0`, `num_ctx: 4096`, `num_predict <= 128` (`lines`) / `96` (`web-lines`). Buffers the entire JSON response into `proposal`.
7. **Citation validation** (`server/workflows.ts:577-631`, `server/grounding.ts:56-162, 511-620`): Parses JSON with Zod, enforces exact/normalized substring match (`passageRange()`), directive guards, duration/date/scope/two-doc comparison checks, and renders Markdown with offset-verified `[n]` markers.
8. **SSE streaming** (`server/workflows.ts:285-296, 343-381, 424-480`): Emits `tool` → `sources` → `progress` → `citations` → `token` (paragraph-split post-validation for grounded RAG; live for `generalChat`) → `done` (with `once(res, 'drain', { signal })` backpressure).
9. **Client rendering** (`client/src/copilot.tsx:84-130, 403-482`, `client/src/rich-text.tsx:19-41, 238-257`): `Copilot` coalesces SSE deltas per `requestAnimationFrame` into an external `replyStream` store; `RichText` generates a per-render 128-bit random salt to inject offset-verified citation buttons inside `react-markdown` + `rehype-katex` (`output: 'mathml'`).

---

## 5. Live Read-Only VPS Resource Inspection (2026-12-30 ~11:38 IST)

Executed over read-only SSH (`uname`, `lscpu`, `free`, `df`, `uptime`, `docker stats`, `docker inspect`, `ollama ps`, `ollama list`, `cpu.stat`). No secrets or document contents accessed.

- **Host:** Linux `6.17.0-1020-oracle` `aarch64` · **2 vCPUs** (`Neoverse-N1`, 2 cores, 1 thread/core) · uptime `32 days, 9:53` · load average `0.63, 0.82, 0.66`.
- **Memory:** `11 GiB` total · `7.8 GiB` used · `3.8 GiB` available · **`0 B` swap**.
- **Disk:** `/dev/sda1` `96 G` total · `72 G` used (**`75%`**) · `25 G` available.
- **Ollama loaded models (`ollama ps`):**
  - `qwen3.5:4b-q4_K_M` (`3.3 GB` on disk / **`3.7 GB` RAM**, `100% CPU`, `CONTEXT 4096`, `llamacpp`, `UNTIL Forever`)
  - `qwen3-embedding:0.6b` (`639 MB` on disk / **`1.2 GB` RAM**, `100% CPU`, `CONTEXT 4096`, `llamacpp`, `UNTIL Forever`)
- **Container consumption (`docker stats`):**

| Container | CPU | RAM Used / Limit | RAM % | Net I/O | Block I/O |
| --- | ---: | --- | ---: | --- | --- |
| `inframind-ollama-1` | 0.00% (idle) | **5.705 GiB / 6.5 GiB** | **87.77%** | 32.2 MB / 308 MB | **90.3 GB** / 0 B |
| `inframind-mongo-1` | 0.40% | 173.8 MiB / 768 MiB | 22.64% | 72.8 MB / 268 MB | 331 MB / **15.8 GB** |
| `inframind-app-1` | 3.04% | 102.3 MiB / 640 MiB | 15.99% | 15.7 MB / 4.31 MB | 3.58 MB / 0 B |
| `study-atlas-admin-1` | 0.00% | 158.7 MiB / 768 MiB | 20.66% | 851 kB / 1.85 MB | 79.5 MB / 0 B |
| `study-atlas-student-1` | 0.00% | 145.3 MiB / 768 MiB | 18.91% | 286 MB / 472 MB | 64.4 MB / 270 kB |
| `wordpress-playground-wordpress-1` | 0.00% | 122.9 MiB / **11.65 GiB (no limit)** | 1.03% | 406 MB / 280 MB | 91.2 MB / 157 MB |
| `wordpress-playground-db-1` | 0.01% | 115.8 MiB / **11.65 GiB (no limit)** | 0.97% | 55.4 MB / 360 MB | 9.04 MB / 59.3 MB |
| `ranote-website-1` | 0.00% | 70.8 MiB / 768 MiB | 9.22% | 877 kB / 23.5 MB | 7.54 MB / 238 kB |
| `study-atlas-worker-1` | 0.00% | 63.36 MiB / 1 GiB | 6.19% | 9.87 MB / 8.06 MB | 41.3 MB / 0 B |
| `study-atlas-database-1` | 0.01% | 61.19 MiB / 1 GiB | 5.98% | 837 MB / 1.2 GB | 80.4 MB / 284 MB |
| `wordpress-playground-nginx-1` | 0.00% | 3.55 MiB / **11.65 GiB (no limit)** | 0.03% | 247 MB / 824 MB | 37.2 MB / 4.1 kB |

- **Cgroup v2 CPU throttling (`cpu.stat`):**
  - `inframind-app-1`: `nr_periods=0`, `nr_throttled=0` (uncapped, `nanocpus=0`).
  - `inframind-mongo-1`: `nr_periods=0`, `nr_throttled=0` (uncapped, `nanocpus=0`).
  - **`inframind-ollama-1`:** `nr_periods=1,832,141`, **`nr_throttled=1,482,567` (80.9%)**, **`throttled_usec=68,129,978,007` (18.92 hours cumulative throttle time)**.

> **Note:** `inframind-ollama-1` did not match the `docker inspect` filter output in the script snippet (only `app` and `mongo` printed) — its `1.75` CPU cap and `6656m` memory limit are inferred from `docker stats` (`6.5 GiB`) and `deploy/compose.oracle-4b.yaml:15-16`. Also `mongosh` counts returned empty (likely requires auth inside container, which was intentionally not bypassed).

---

## 6. Audit of Historical Measurements

| Measurement | Status in Repo | Source / Explanation |
| --- | --- | --- |
| **Synthetic evaluation: `37/50` passed** | **Verified** | `README.md:64`: staging comparison 3.1.1 → 3.1.2 (Dec 17, 2026) on 50 questions across 5 synthetic PDFs: `23 → 37` pass. Also displayed on `client/src/landing.tsx:35`. Single sequential worker, reviewer familiar with fixtures. |
| **Staging median latency: `8.95 s`** | **Verified** | `README.md:64`: same 50-question set improved `14.54 s → 8.95 s`. |
| **Deterministic table calculations: `130 ms`** | **Verified** | `README.md:65`: 11 calculation questions within those 50 improved `1 → 9` pass and `16.41 s → 0.13 s` median (bypass LLM via `table-facts.ts`, `derived.ts`, `quantities.ts`). Shown as `0.13 s median` in `client/src/landing.tsx:36`. |
| **Other verified repo baselines** | **Verified** | `README.md:66-67`: 4 follow-ups `1 → 4` pass (`7.40 s → 16.78 s`); separate 150-question regression `91 → 108` pass (`27.66 s → 23.98 s`). `docs/releases/v0.1.0/README.md:67-75`: v0.1.0 4B Oracle baseline `40.05 s / 105.47 s` → `22.53 s / 48.86 s` median/P95, OOM kills `3 → 0`. `README.md:73`: local Chromium React typing task `69 ms → 12.5 ms`. |
| **Cold guest query: `6186 ms`** | **Unverified in repo** | Not found in `docs/`, `README.md`, `server/`, or `evaluation/`. Consistent with code: `Retrieval.visitorPassages()` (`server/retrieval.ts:18-39`) embeds the entire static demo corpus on first request, and `keep_alive` defaults to `1m` (`server/config.ts:53`). |
| **Document retrieval: `6145 ms`** | **Unverified in repo** | Not found in repo files. Consistent with cold `ai.embed()` call + full MongoDB chunk cursor scan (`server/retrieval.ts:67-86`) + synchronous `validVector`/`measuredCosine`/`tokens` loops. |
| **Warm repeated query: `132 ms`** | **Unverified in repo** | Not found in repo files. Consistent with warm `Retrieval.samples` cache + deterministic fast-path skipping `ai.generate()`. |
| **Historical regression p95: `114.58 s`** | **Unverified in repo** | Not found in repo files (closest documented figures: `105.47 s` in `docs/releases/v0.1.0/README.md:70` and `97.75 s` in `README.md:85`). Explained by `AI_TIMEOUT_MS=180000` (`server/config.ts:49`), `AI_QUEUE_TIMEOUT_MS=120000` (`deploy/compose.oracle-4b.yaml:10`), single-slot serialization, and 80.9% CPU throttling on Ollama. |

---

## 7. Existing Caching, Concurrency, Indexing & Queue Mechanisms

Before adding Redis, BullMQ, or external services, note what **already exists**:

| Mechanism | Scope | Details | Location |
| --- | --- | --- | --- |
| `Ollama` lane lock | In-process | Lanes `'chat'` (1), `'files'` (1), `'both'` (exclusive barrier with starvation guard). `queueLimit` default `4` (Oracle `1`), `queueTimeoutMs` default `15s` (Oracle `120s`). | `server/ollama.ts:69-128`, `server/config.ts:50-51` |
| `spaceWrites` mutex | In-process | Per-`spaceId` promise chain preventing delete-vs-write races; auto-cleans map keys in `finally`. | `server/spaces.ts:11-28` |
| `Retrieval.samples` | In-process | Permanent cache + singleflight `samplesLoading` for bundled guest demo corpus embeddings. | `server/retrieval.ts:15-39` |
| `Incident.embedding` | MongoDB | Lazy embedding cache on resolved incidents; invalidated on `PATCH` via `$unset`. | `server/retrieval.ts:159-177`, `server/incidents.ts:42` |
| `articleCache` | In-process | Cap `16`, TTL `120s`, singleflight + ref-counted abort for Wikipedia extracts. | `server/research.ts:60-97` |
| `guestPlaces` | In-process | Cap `16` (clears map when full), TTL `300s` for guest preset locations. | `server/lookup.ts:320-336` |
| `express-rate-limit` | In-process | Default `MemoryStore`; login `8/10m`, spaces/docs writes `20/m`, AI `15/m`, demo `active >= 2`. | `server/auth.ts:91`, `server/spaces.ts:46`, `server/knowledge.ts:278`, `server/workflows.ts:135-145` |
| `Conversation` OCC | MongoDB | Optimistic concurrency (`__v`) on turn append. | `server/workflows.ts:369-373` |
| Startup reconciliation | MongoDB | Marks interrupted `SpaceFile` as `'paused'`, deletes abandoned `'indexing'`/`'deleting'` docs and stale reindex chunks. | `server/knowledge.ts:121-140`, `server/index.ts:16` |
| **Missing** | — | Query embedding cache, document chunk/embedding cache, precomputed chunk L2 norms, BM25/inverted index, singleflight on retrieval/query embeds. | — |

**Conclusion on Redis / BullMQ:** Do **not** add Redis or BullMQ on this VPS right now. Traffic is low (tens of requests/week per historical telemetry), there is only one Node.js replica, RAM headroom is tight (`3.8 GiB` available, `0 B` swap), and adding a Redis/worker stack solves a coordination problem you do not have while worsening memory pressure.

---

## 8. Prioritized Bottlenecks & Findings

Confidence levels: **High** (verified directly in code and/or live VPS output), **Medium** (code-verified mechanism, runtime magnitude depends on corpus growth/load).

### P0 — Critical Reliability & Latency Drivers

| ID | Finding | Evidence (File & Line) | Confidence | Impact / Cost / Risk |
| --- | --- | --- | --- | --- |
| **P0-1** | **Ollama cgroup CPU throttling (80.9%) + 0 B host swap + 87.8% container RAM** | Live `cpu.stat`: `1,482,567 / 1,832,141` periods throttled (`68,130 s` cumulative); `free -h`: `0 B` swap; `docker stats`: `5.705 / 6.5 GiB`; `deploy/compose.oracle-4b.yaml:15-16` | **High** | **Benefit:** Re-tuning CPU quota vs CFS bursts and adding 2–4 GiB swap eliminates hard OOM kill risk and reduces inference jitter. **Cost:** Low (host/compose config). **Risk:** Too high a CPU quota on Ollama can starve SSH/Caddy/co-tenants on a 2-core host. |
| **P0-2** | **Co-tenant `wordpress-playground-*` containers have NO memory limits** | Live `docker stats`: `nginx`, `wordpress`, `db` all show `11.65 GiB` limit (= full host RAM) with `0 B` swap | **High** | **Benefit:** Capping WordPress containers prevents a PHP/MySQL spike from OOM-killing `inframind-ollama-1` (`5.7 GiB` RSS = top OOM-killer target). **Cost:** Trivial. **Risk:** Low if sized conservatively (e.g., 256–512 MiB each). |
| **P0-3** | **Production config drift & missing `ollama` healthcheck** | Live `ollama ps` shows `UNTIL Forever` vs `deploy/compose.oracle-4b.yaml:8` (`KEEP_ALIVE: 2m`) vs `server/config.ts:53` (`1m`); `compose.yaml:36-37` uses `service_started` for `ollama`; `deploy/compose.oracle-4b-optimized.yaml` is untracked | **High** | **Benefit:** Reproducible deploys, accurate rollbacks, and proper startup readiness gating. **Cost:** Low. **Risk:** Minimal. |
| **P0-4** | **Prompt bloat vs `num_ctx: 4096` + buggy output-token regex** | `server/grounding.ts:201,421,456` sends up to `48 × 1600` chars (~76 KB) into `num_ctx: 4096` (`server/ollama.ts:232`); `server/ollama.ts:218` regex `/^\d+(?: \[source |\. ")/gm` misses compact PDF format (`grounding.ts:487`), defaulting to max `128` tokens | **High** | **Benefit:** Capping prompt budget in tokens/chars (e.g., top `N` lines within `~2800` input tokens) cuts `promptEvalMs`—the largest component of CPU-bound Qwen latency—and prevents silent truncation. **Cost:** Low–Medium. **Risk:** Over-trimming can hurt recall on multi-doc comparisons; must gate against eval sets. |
| **P0-5** | **Backup, off-host copy & restore drill gaps** | `docs/DEPLOYMENT.md:10,26`, `docs/releases/v0.1.0/README.md:59,91-92`: manual `mongodump`, same-host backups only, no full restore drill, VPS reboot untested, standalone MongoDB SPOF | **High** | **Benefit:** Protects against host/disk loss (`75%` disk used). **Cost:** Low (automated nightly compressed dump to OCI Object Storage + quarterly restore test). **Risk:** None. |

### P1 — High-Impact Latency & Correctness Improvements

| ID | Finding | Evidence (File & Line) | Confidence | Impact / Cost / Risk |
| --- | --- | --- | --- | --- |
| **P1-1** | **Zero query embedding cache & zero retrieval singleflight** | `server/retrieval.ts:141-147` calls `ai.embed([query, ...components])` on every non-keyword query; no singleflight for query embeds or incident backfills (`retrieval.ts:159-177`) | **High** | **Benefit:** Small bounded LRU cache (e.g., 256 entries, 5–10 min TTL, keyed by `embedModel + normalizedQuery`) eliminates redundant `/api/embed` calls on repeated/demo/follow-up queries. **Cost:** Low (~50 LOC). **Risk:** Low. |
| **P1-2** | **Full MongoDB chunk scan + redundant CPU math on every query** | `server/retrieval.ts:41-102` streams up to `5,000` (team) / `12,000` (space) chunks including raw `[Number]` embeddings per query; `server/rag.ts:182-190` recomputes `y += b[i]**2` norm per chunk; `validVector()` runs `.every()/.some()` per query; `rank()` re-tokenizes every chunk with Unicode regex (`rag.ts:210`) | **High** | **Benefit:** Precomputing chunk L2 norm at ingest, moving `validVector` check to ingest/load, and adding a bounded in-memory index cache invalidated by `spaceId + activeRevision` cuts CPU + MongoDB wire I/O per query by orders of magnitude for active spaces. **Cost:** Medium. **Risk:** Watch heap size on `640 MiB` `app` container — store embeddings as `Float32Array` (4×–8× smaller than JS `number[]`!) and cap total cached vectors. |
| **P1-3** | **Concurrent `'chat'` + `'files'` lanes can hit single Ollama simultaneously** | `server/ollama.ts:86-106`, `server/workflows.ts:171,699`: private `/chat` holds `'chat'` while private `/retrieve` holds `'files'`; both hit the same CPU-bound Ollama instance without lock inside `embed()`/`stream()` | **High** | **Benefit:** Prevents simultaneous embed + generation thrashing on 2 CPU cores (matches `OLLAMA_NUM_PARALLEL=1`). Consider prioritizing interactive `'chat'` ahead of background file embedding batches inside the scheduler. **Cost:** Low. **Risk:** Long uploads could slightly wait behind chat (desired UX). |
| **P1-4** | **Missing MongoDB indexes for hot paths** | `server/models.ts`: `SpaceFile` calls `clearIndexes()` (`:149-153`), losing `{ status, embeddingModel }`; `Chunk`/`SpaceChunk` lack `{ documentId, revision, part }` for ordered resume (`server/knowledge.ts:238`); `Incident` lacks `{ createdAt: -1 }` and `{ status, updatedAt: -1 }`; `Conversation` lacks `{ spaceId: 1 }` (`server/spaces.ts:86`); `Document` lacks `{ status, visibility, createdAt: -1 }` | **High** | **Benefit:** Eliminates collection scans and in-memory sorts as collections grow. **Cost:** Low (small index additions). **Risk:** Negligible. |
| **P1-5** | **Unbounded `AI_QUEUE_TIMEOUT_MS=120s` and `AI_TIMEOUT_MS=180s` amplify tail latency** | `deploy/compose.oracle-4b.yaml:10`, `server/config.ts:49-51`: slow/stuck calls linger for up to 2–3 minutes; `stream()` retries once on `502/503` inside the same deadline (`server/ollama.ts:157-162`); mixed queries (`lookup.ts:878-892`) run 2 sequential LLM calls | **High** | **Benefit:** Tighter timeouts + fast-fail when queue is saturated improves worst-case UX and prevents client timeouts from piling up work. **Cost:** Low. **Risk:** Must stay above legitimate slow CPU generations (e.g., 60–90 s). |
| **P1-6** | **Unbounded `Conversation.turns[]` embedded array** | `server/models.ts:111-119`: each turn embeds full `sources` text, `citations`, `execution`, `tool` inside one MongoDB doc (16 MB BSON hard limit) | **Medium** | **Benefit:** Cap turn count or move turn history / large `sources` blobs to a separate `turns` collection indexed by `{ conversationId, seq }`. **Cost:** Medium. **Risk:** Requires migration/dual-read. |
| **P1-7** | **`GET /api/observability` has no role check (`viewer` can read)** | `server/observability.ts:42`: gated by `requireAccount` and blocked for `guest`, but lacks `allow('admin', 'operator')` | **High** | **Benefit:** Tightens least-privilege boundary for team accounts. **Cost:** 1 line. **Risk:** None. |
| **P1-8** | **Unnecessary `Incident` embedding projection** | `server/retrieval.ts:111-114`: `Incident.find(...).limit(50).lean()` lacks `.select()`, pulling full `embedding` arrays even on `keyword` strategy | **High** | **Benefit:** Saves MongoDB transfer & heap allocation on keyword queries. **Cost:** 1 line. **Risk:** None. |

### P2 — Medium-Term Performance, Frontend & CI Polish

| ID | Finding | Evidence (File & Line) | Confidence | Impact / Cost / Risk |
| --- | --- | --- | --- | --- |
| **P2-1** | **Frontend `rich-text` chunk is 40.2% of total gzipped payload (`142.6 KB / 346 KB`)** | `dist/assets/rich-text-CuyL71gP.js` (`458K` raw / `142.6K` gz); `client/src/rich-text.tsx:8,196-210` statically imports `mdast-util-to-markdown` (only used on copy click); `katex` parser bundled even when answers have no math | **High** | **Benefit:** Dynamically import `mdast-util-to-markdown` on click and lazy-load `rehype-katex` only when math delimiters appear. **Cost:** Low–Medium. **Risk:** Slight flash on first math answer. |
| **P2-2** | **Dead assets & unused dependency** | `motion ^15.0.1` in `package.json` has 0 imports in `client/src/`; `client/public/valley.webp` (176 KB) is unreferenced; `server/samples` is imported into initial landing bundle (`client/src/explore-demo.tsx:20`); `@fontsource-variable/geist` ships 5 script subsets (~75 KB) | **High** | **Benefit:** Shrinks repo, build, and initial download payload. **Cost:** Trivial. **Risk:** None (confirm no external reference to `valley.webp`). |
| **P2-3** | **`ExploreDemo` re-renders entire 3-pane demo on every SSE token** | `client/src/explore-demo.tsx:152-156` calls `setStreamText(text)` per token without RAF coalescing or `replyStream` | **High** | **Benefit:** Reuse `Copilot`'s `replyStream` + RAF pattern for smoother streaming on mobile. **Cost:** Low. **Risk:** None. |
| **P2-4** | **10s health poll triggers full `App → Workspace → Copilot` re-render** | `client/src/workspace.tsx:82` calls `updateAccount(currentAccount)` (`setAccount` in `main.tsx`) with a fresh object every 10 s; `ShellChrome` and `rich-text.tsx:243-249` also allocate new object/array props every render | **High** | **Benefit:** Only call `updateAccount` when account fields actually change; memoize `Citations.Provider` / plugin arrays in `rich-text.tsx`. **Cost:** Low. **Risk:** None. |
| **P2-5** | **Client minor cleanup & cancellation gaps** | `spacesCache` never clears on sign-out (`client/src/spaces.tsx:118`); `bulkAction` lacks `AbortController`/unmount guard (`client/src/space-files.tsx:269-292`); `FileDetailsDialog` timeout uncleaned (`:167`); `createModel` offscreen canvases (~42 MB decoded RGBA for 3 layers × 2 themes) not zeroed on unmount (`client/src/runbook-model.ts:386-395`) | **Medium** | **Benefit:** Cleaner lifecycle & lower peak browser memory on theme toggles. **Cost:** Low. **Risk:** None. |
| **P2-6** | **CI blind spots** | `.github/workflows/ci.yml`: no desktop Playwright project (only `mobile Chrome`), no `runtime-ocr` Docker build test, no container image scan (Trivy/Grype), no `compose.yaml` validation, unpinned `node:22-bookworm-slim` / `mongo:8.0` digests | **High** | **Benefit:** Catches desktop regressions and supply-chain issues pre-deploy. **Cost:** Low. **Risk:** Slightly longer CI time. |
| **P2-7** | **`Workspace` `POST /spaces/:id/files` quota check reads `$binarySize` across all owner files + binary `sourceBytes` stored inline** | `server/knowledge.ts:212-227`, `server/models.ts`: 5 MB buffers live directly in `Document`/`SpaceFile` docs (and `fromCookie` compiles `new RegExp` per request, `server/auth.ts:43-44`) | **Medium** | **Benefit:** Track `sourceSizeBytes` as a denormalized integer field on upload; hoist cookie regex to module scope. (Keep inline bytes until >250 MB/host warrants GridFS or OCI Object Storage.) **Cost:** Low. **Risk:** Low. |
| **P2-8** | **Docs / eval script drift** | `evaluation/independent/README.md:31` references missing `evaluation/production.mjs`; `docs/releases/v0.1.0/README.md:78-82` links external JSONL files absent locally; version titles say `3.1` vs `3.1.3` | **High** | **Benefit:** Restores reproducible auditing. **Cost:** Low. **Risk:** None. |

### P3 — Long-Term Architectural Evolution (Only When Triggered by Growth)

- **Multi-process / durable indexing** (triggered only if running >1 app replica or >10 concurrent uploads): replace in-process `Ollama` lock, `spaceWrites`, `MemoryStore`, and startup `reconcileDocuments()` with MongoDB-backed lease jobs (still before Redis!).
- **Vector index / dedicated retrieval engine** (triggered only if a single space or team corpus consistently exceeds `~20k–50k` chunks): evaluate `sqlite-vec`/HNSW sidecar or moving to MongoDB Atlas / pgvector rather than self-hosting a separate heavy JVM/Rust vector DB on a 11 GiB host.
- **Dedicated inference capacity** (triggered if concurrent real users exceed ~1–2 active Qwen generations/min): either upgrade OCI shape (e.g., Ampere A1 4 OCPU / 24 GB) or offload optional LLM calls to a fast API provider while keeping embeddings/retrieval self-hosted.
- **Precomputed chunk `Float32Array` store / BM25 inverted index** (triggered if keyword/hybrid retrieval p95 exceeds `250 ms` warm).
- **Zero-downtime blue/green app deploys + MongoDB replica set / managed backups** (triggered when SLA requires <1 min RPO or zero restart drops).

---

## 9. Proposed Architecture (VPS-Proportional — No Microservices, No Redis)

```mermaid
flowchart TB
  subgraph Client["Browser (~260 KB gz target after splitting katex & mdast-to-md)"]
    UI["WorkspaceShell + Copilot (RAF store) + ExploreDemo (RAF store)"]
    Lazy["Lazy: Clerk · rich-text · katex (on math) · mdast-to-md (on copy)"]
  end

  subgraph VPS["Oracle Cloud ARM64 VPS (2 vCPU, 11 GiB RAM + 2–4 GiB Swap)"]
    Caddy["Caddy (explicit INFRAMIND_TRUSTED_PROXY)"]

    subgraph App["inframind-app-1 (640 MiB limit)"]
      Auth["Auth + Role Guards (incl. /observability admin/operator)"]
      Sched["Unified Priority Scheduler<br/>Priority 1: Interactive Chat/Embed<br/>Priority 2: Background File Indexing<br/>Tighter queue & inference timeouts"]
      Cache["Bounded In-Process Caches<br/>1. Query Embed LRU (256 entries, 10m TTL)<br/>2. Space Index Cache (Float32Array + L2 norm,<br/>   keyed by spaceId + activeRevision, capped RAM)<br/>3. Singleflight on embed & incident backfill"]
      Prompt["Token-Budgeted Prompt Builder<br/>Hard cap ~2800 input tokens + fixed num_predict regex"]
      SSE["SSE Writer (live generalChat, buffered validated RAG)"]
    end

    subgraph Mongo["inframind-mongo-1 (768 MiB limit, WT 0.25 GB)"]
      DB["Indexed Collections + sourceSizeBytes<br/>(Future: separate turns collection)"]
    end

    subgraph Ollama["inframind-ollama-1 (6.5 GiB limit, tracked Compose + healthcheck)"]
      Models["qwen3.5:4b-q4_K_M + qwen3-embedding:0.6b<br/>Tuned CPU quota (1.75–1.9 vCPU or cpulimit profile)<br/>OLLAMA_NUM_PARALLEL=1, LLAMA_ARG_CACHE_RAM=512"]
    end

    Backup["Nightly mongodump → OCI Object Storage<br/>(Off-host backup + tested restore)"]
    Tenants["Co-tenant Containers<br/>(ALL capped with mem_limit incl. WordPress)"]
  end

  UI --> Caddy --> Auth --> Sched
  Sched --> Cache
  Cache --> DB
  Cache -->|"cache miss only"| Models
  Sched --> Prompt --> Models
  Prompt --> SSE
  DB -.-> Backup
```

---

## 10. Resource Estimates for the Existing VPS

| Component | Current Live Usage / Limit | Proposed Limit / Footprint | Notes |
| --- | --- | --- | --- |
| Host RAM | `11 GiB` total (`7.8 GiB` used, `3.8 GiB` avail) | `11 GiB` + **`2–4 GiB` swapfile** | Safety net against sudden spikes; swap is NOT for active LLM weights. |
| `inframind-ollama-1` | `5.705 / 6.5 GiB` (87.8%), `1.75` CPU (80.9% throttled) | `6.5 GiB` limit, benchmark `1.75` vs `1.9` CPU | Keep `LLAMA_ARG_CACHE_RAM=512`, `OLLAMA_MAX_LOADED_MODELS=2`, `OLLAMA_CONTEXT_LENGTH=4096`. |
| `inframind-mongo-1` | `174 / 768 MiB` (WT `0.25 GB`) | `768 MiB` (WT `0.25 GB`) | Plenty of headroom; add missing indexes (~1–5 MB extra). |
| `inframind-app-1` | `102 / 640 MiB` (16%) | `640 MiB` (+ `~15–40 MiB` for `Float32Array` index cache & query embed LRU) | `12,000` vectors × `1024` dims × `4 B` = **49 MiB** (only if all 12k cached; cap cache e.g. `<= 64 MiB`). |
| Study Atlas (4) + Ranote (1) | `~500 MiB` used / `3.25 GiB` combined limits | Unchanged | Nearly idle (`0.00–0.01%` CPU). |
| WordPress (3) | `~242 MiB` used / **unbounded** | Cap: `nginx 64m`, `wordpress 384m`, `db 512m` | Prevents runaway spikes from killing Ollama. |
| Disk (`/dev/sda1`) | `72 G / 96 G` (**75%**) | Monitor; prune unused Docker images/layers | Leave `>= 15–20 G` free for MongoDB writes & image builds. |

---

## 11. Recommended Implementation Sequence

| Phase | Changes | Expected Benefit | Cost | Risk |
| --- | --- | --- | --- | --- |
| **Phase 1 — Safety & Config Hygiene (P0)** | Add 2–4 GiB host swap; cap `wordpress-playground-*` memory; commit live Ollama override into repo; add `ollama` healthcheck (`depends_on: service_healthy`); automate off-host `mongodump` + run one restore drill; add `allow('admin','operator')` to `/observability`. | Eliminates OOM/data-loss cliff and config drift. | Very Low (half day) | Very Low |
| **Phase 2 — Quick Server Wins (P1)** | Add missing MongoDB indexes (`SpaceFile`, `Chunk`/`SpaceChunk`, `Incident`, `Conversation`, `Document`); add `.select()` on `Incident` keyword path; add denormalized `sourceSizeBytes`; add bounded query-embedding LRU cache + singleflight; fix `ollama.ts:218` line-count regex; unify priority gate for `'chat'` vs `'files'`. | Removes redundant embeds, collection scans, and embed+chat contention. | Low (1–2 days) | Low |
| **Phase 3 — Prompt & Retrieval Speed (P0/P1)** | Token-budget prompt trimming inside `grounding.ts` (keep `<= ~2800` input tokens); precompute chunk L2 norms at ingest; add capped `Float32Array` index cache keyed by `spaceId + activeRevision`; tune `AI_QUEUE_TIMEOUT_MS` / `AI_TIMEOUT_MS`. | Biggest drop in Qwen `promptEvalMs` and retrieval CPU/wire I/O. | Medium (2–4 days) | Medium (eval-gated) |
| **Phase 4 — Frontend & CI Polish (P2)** | Lazy-load `mdast-util-to-markdown` and `rehype-katex`; remove unused `motion` + dead `valley.webp`; reuse `replyStream` + RAF in `ExploreDemo`; stop 10 s `updateAccount` full-tree re-renders; fix minor cleanup/abort gaps; add desktop Playwright + `runtime-ocr` build to CI. | Smaller bundle, smoother streaming, stronger regression net. | Low–Medium (1–2 days) | Low |
| **Phase 5 — Scale Trigger Only (P3)** | Separate `turns` collection; durable Mongo-backed jobs for multi-replica; OCI shape upgrade (e.g., 4 OCPU / 24 GB) or optional external LLM fallback. | Unlocks multi-user concurrency. | Higher | Higher |

---

## 12. Benchmark & Rollback Strategy

### Before/After Benchmark Protocol
1. **Retrieval & deterministic baseline (no LLM variance):** Run `npm test` + `evaluation/run.ts` (fixed corpus/embeddings) and record `rankingP95Ms`, `recallAtK`, `mrr`, and `noMatchRate` before and after Phases 2–3.
2. **Paired live Qwen benchmark (controlled):** Run the same 10–15 grounded questions (mix of fast-path, single-doc, multi-doc comparison, calculation, and general chat) sequentially **before and after** each phase, recording:
   - `embeddingMs`, `promptEvalMs`, `generationMs`, `firstTextMs`, `elapsedMs`, `promptTokens`, `tokensPerSecond` (already emitted by `Operation` telemetry in `server/observability.ts`).
   - Ollama cgroup delta (`nr_throttled / nr_periods`, `throttled_usec`).
   - Answer accuracy against expected citations/values (especially after Phase 3 prompt trimming).
3. **Quality gate:** Never ship prompt-budget changes if `evaluation/complex` or `evaluation/unseen` or the 50-question synthetic set regresses in pass count or citation correctness.
4. **Bundle gate:** Keep `node scripts/check-bundle.mjs` passing (target dropping from `346 KiB` toward `~260 KiB` gz in Phase 4).

### Rollback Strategy
- **Application changes:** Retain the previous Docker image tag on disk (`inframind-app:<prev-tag>`) and use a timed watchdog rollback script (same pattern already used in `~/inframind-backups/<release>/`): if `/api/readyz` fails or regression checks fail within the acceptance window, revert the Compose image tag and run `docker compose up -d --no-deps --no-build --pull never --wait app`.
- **Database changes:** All Phase 2 index additions are **additive and online** (`createIndex`), safe to keep on rollback. Before any future Phase 5 schema migration (e.g., splitting `Conversation.turns`), take a verified `mongodump --archive --gzip` off-host and use expand-and-contract dual-writes.
- **Host / Compose changes:** Record previous `sysctl`/swap, `deploy/compose.oracle-4b.yaml`, and container limits before applying changes so any resource adjustment can be reverted in one command without restarting `inframind-mongo-1`.
