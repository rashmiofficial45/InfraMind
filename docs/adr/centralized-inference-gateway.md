# ADR-001: Centralized Inference Gateway (Node.js / TypeScript)

- **Status:** Accepted & Implemented (Phase 6)
- **Date:** 2026-12-30
- **Context:** InfraMind runs CPU-only `qwen3.5:4b-q4_K_M` and `qwen3-embedding:0.6b` inside a single `ollama:0.40.21` container (`OLLAMA_NUM_PARALLEL=1`, `1.75` vCPU, `6.5 GiB` limit) on a 2-vCPU, `11.65 GiB` ARM64 VPS.

## Problem (in simple words)

Before Phase 6, the queueing lock lived **inside** the Node.js app's RAM (`server/ollama.ts`). That worked when there was only one app container. The moment we add a second app replica, a staging container, or a BullMQ background worker, each process has its own separate line — so two processes can send requests into single-lane Ollama at the same time, spiking CPU throttling and latency. Worse, aborting an HTTP request from Node does not prove `llama.cpp` has stopped burning CPU, so a follow-up request can collide with lingering work.

## Decision

Introduce a lightweight, zero-dependency Node.js/TypeScript HTTP **Centralized Inference Gateway** (`gateway/`) running as its own tiny container (`mem_limit: 128m`, `cpus: 0.25`, no published host ports), reusing the **same** `linux/arm64` Docker image with `CMD ["node", "dist-server/gateway/index.js"]`.

Enforce network isolation in Docker Compose:
- `ollama` moves onto an **internal-only** network (`inference_net`).
- `app` (and future workers) sit on `app_net` only, with `OLLAMA_URL=http://gateway:11435` and `AI_SERIALIZE_OLLAMA=0`.
- `gateway` bridges `app_net` ↔ `inference_net` — making bypass **physically impossible** at the network layer.

```mermaid
flowchart LR
  App["inframind-app-1<br/>(app_net, storage_net)"] -->|"X-Request-Id, X-InfraMind-Priority,<br/>X-InfraMind-Gateway-Token"| GW["inframind-gateway-1<br/>(app_net, inference_net)<br/>maxConcurrency=1 · priority queue<br/>fairness · circuit breaker"]
  Worker["Future BullMQ Worker<br/>(app_net, storage_net)"] -->|"priority: background"| GW
  GW -->|"inference_net (internal only)<br/>admin routes blocked"| OLL["inframind-ollama-1<br/>OLLAMA_NUM_PARALLEL=1"]
```

## Key Design Choices

| Feature | Choice | Why |
| --- | --- | --- |
| Admission control | Single process-wide queue (`maxConcurrency=1`) | Matches `OLLAMA_NUM_PARALLEL=1` directly; zero Redis lock complexity needed for 1 gateway instance |
| Priority & fairness | `interactive > background`; admit 1 `background` after `2` consecutive `interactive` skips | Keeps live user chat snappy without permanently starving PDF ingestion |
| Backpressure | Bounded queues (`4` interactive, `8` background); HTTP `429` (full) / `503` (timeout, circuit open, draining) + `Retry-After` | Fails fast instead of exhausting sockets or memory |
| Cancel / restart safety | Slot stays locked until upstream socket emits `close`/`end`/`error` (bounded by `cancelGraceMs=5000`); `SIGTERM` drains in-flight work before exit; optional `startupCooldownMs` | Prevents overlapping inference if upstream `llama.cpp` is still winding down after a client disconnect or restart |
| Circuit breaker | `CLOSED → OPEN` after `3` consecutive transport/timeout/`5xx` errors; `HALF_OPEN` single probe after `15 s` | Stops piling up 180 s timeouts when Ollama is down or crashing |
| Security | Route allowlist (`POST /api/chat`, `/api/generate`, `/api/embed`; `GET /api/tags`, `/api/ps`), optional constant-time `X-InfraMind-Gateway-Token`, internal headers stripped before forwarding to Ollama | Blocks `/api/pull`, `/api/delete`, `/api/push`, and unauthorized callers |
| Observability | `X-Request-Id` propagation, structured JSON logs (zero prompts/PII), `/metrics` rolling `p50/p95` ring buffers for `queueWaitMs` vs `upstreamMs` | Separates queueing delay from real model execution time |

## Alternatives Considered

1. **Keep in-process gate only:** Rejected — breaks as soon as a BullMQ worker, second replica, or staging process is introduced.
2. **Redis-based distributed lock (Redlock / Lua):** Rejected for now — adds Redis as a hard dependency on the hot inference path and adds failure modes (lock expiry during 50 s CPU prompt eval, split-brain renewal). Revisit only if the gateway itself is scaled to >1 instance across multiple hosts.
3. **NGINX / Envoy proxy:** Rejected — cannot express InfraMind's priority queue with anti-starvation fairness, upstream-lingering cancel lock, or custom Ollama route allowlist cleanly without Lua/Wasm scripts.
4. **Kafka / RabbitMQ:** Rejected — overkill for synchronous streaming chat SSE and adds hundreds of MiB of RAM on a 2-vCPU VPS.

## Failure Modes & Mitigations

- **Gateway crashes while Ollama is mid-generation:** `startupCooldownMs` delays new admissions on restart; `restart: unless-stopped` brings it back within ~1 s.
- **Ollama hangs or becomes unreachable:** Per-request timeout (`60 s` embed / `180 s` chat) + circuit breaker opens after 3 failures and returns `503 + Retry-After`.
- **Client drops SSE connection mid-stream:** Gateway destroys upstream socket and keeps the slot locked until upstream closes (or `cancelGraceMs` expires), logging `lingering: true` if forced.
- **App attempts blind retry on gateway backpressure:** `server/ollama.ts` detects gateway `x-request-id` + `retry-after` headers on `429`/`503` and fails fast instead of storming the queue.
- **Rollback:** Re-attach `inframind-ollama-1` to `inframind_app_net` (zero restart), restore `deploy/compose.oracle-4b-optimized.yaml.bak-pre-rc7-20261230` (or RC7 image), and restart `app`.

## Interview-Ready Summary

> "On a single-lane 2-vCPU LLM box, in-process mutexes stop working the second you add a background worker or second replica. I built a ~400-line zero-dependency Node.js inference gateway and isolated Ollama on an internal Docker network so bypass is impossible. It enforces `maxConcurrency=1`, priority scheduling with anti-starvation fairness, bounded queues with `429/503 + Retry-After`, a 3-state circuit breaker, streaming NDJSON pass-through, and a lingering-upstream cancel lock — without needing Redis, Kafka, or Envoy."
