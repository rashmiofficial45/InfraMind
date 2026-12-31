import { randomUUID, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type { GatewayConfig } from './config.js';
import { CircuitBreaker } from './circuit-breaker.js';
import { AdmissionScheduler, GatewayRejectError, type Priority } from './scheduler.js';

const INFERENCE_PATHS = new Set(['/api/chat', '/api/generate', '/api/embed']);
const PROBE_PATHS = new Set(['/api/tags', '/api/ps']);
const SAMPLE_CAPACITY = 512;

class LatencyWindow {
  private readonly samples: number[] = [];
  private cursor = 0;

  push(ms: number) {
    if (!Number.isFinite(ms) || ms < 0) return;
    if (this.samples.length < SAMPLE_CAPACITY) {
      this.samples.push(ms);
    } else {
      this.samples[this.cursor] = ms;
      this.cursor = (this.cursor + 1) % SAMPLE_CAPACITY;
    }
  }

  stats() {
    if (!this.samples.length) return { count: 0, p50Ms: null, p95Ms: null };
    const sorted = [...this.samples].sort((a, b) => a - b);
    const p = (q: number) => Math.round(sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] * 100) / 100;
    return { count: sorted.length, p50Ms: p(0.5), p95Ms: p(0.95) };
  }
}

function logEvent(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, unknown> = {}) {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, service: 'inference-gateway', event, ...fields });
  if (level === 'error') console.error(line);
  else console.log(line);
}

function requestIdFrom(req: http.IncomingMessage): string {
  const raw = req.headers['x-request-id'];
  if (typeof raw === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(raw)) return raw;
  return randomUUID();
}

function priorityFrom(req: http.IncomingMessage, path: string): Priority {
  const raw = req.headers['x-inframind-priority'];
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    if (norm === 'background') return 'background';
    if (norm === 'interactive') return 'interactive';
  }
  // Safe default: batch embeddings must opt into background or default to background when untagged
  // only if callers omit headers; interactive chat/generate default to interactive.
  return path === '/api/embed' ? 'background' : 'interactive';
}

function constantTimeEquals(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function writeJson(res: http.ServerResponse, status: number, body: object, extraHeaders: Record<string, string> = {}) {
  if (res.headersSent || res.destroyed) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(payload);
}

function readBody(req: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new GatewayRejectError(413, 'PAYLOAD_TOO_LARGE', 'Request payload exceeds gateway limit.', 1));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

export interface GatewayRuntime {
  server: http.Server;
  scheduler: AdmissionScheduler;
  breaker: CircuitBreaker;
  shutdown: () => Promise<boolean>;
  metricsSnapshot: () => object;
}

export function createGateway(config: GatewayConfig): GatewayRuntime {
  const upstreamBase = new URL(config.upstreamUrl);
  const transport = upstreamBase.protocol === 'https:' ? https : http;
  const startedAt = Date.now();
  const scheduler = new AdmissionScheduler({
    maxConcurrency: config.maxConcurrency,
    interactiveQueueLimit: config.interactiveQueueLimit,
    backgroundQueueLimit: config.backgroundQueueLimit,
    fairnessSkips: config.fairnessSkips,
    queueTimeoutMs: config.queueTimeoutMs,
  });
  const breaker = new CircuitBreaker(config.circuitFailureThreshold, config.circuitResetTimeoutMs);

  const counters = {
    admitted: 0,
    completed: 0,
    failed: 0,
    cancelled: 0,
    rejectedQueueFull: 0,
    rejectedQueueTimeout: 0,
    rejectedCircuitOpen: 0,
    rejectedDraining: 0,
    rejectedCooldown: 0,
    timedOutUpstream: 0,
    upstreamLingering: 0,
    upstreamQuarantines: 0,
    rejectedQuarantined: 0,
    cancelCooldowns: 0,
    denied: 0,
    unauthorized: 0,
    probes: 0,
  };
  const byPath: Record<string, number> = {
    '/api/chat': 0,
    '/api/generate': 0,
    '/api/embed': 0,
  };
  const queueWaitWindow = new LatencyWindow();
  const upstreamWindow = new LatencyWindow();
  let upstreamActive = 0;
  let upstreamQuarantined = false;
  let quarantineSince: number | null = null;
  let quarantineEscalated = false;
  let cancelCooldownUntil = 0;

  const isCoolingDown = () => config.startupCooldownMs > 0 && Date.now() - startedAt < config.startupCooldownMs;
  const isCancelCoolingDown = () => cancelCooldownUntil > Date.now();

  function metricsSnapshot() {
    const mem = process.memoryUsage();
    return {
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      draining: scheduler.isDraining,
      coolingDown: isCoolingDown(),
      cancelCooldownActive: isCancelCoolingDown(),
      upstreamQuarantined,
      quarantineEscalated,
      quarantineAgeMs: quarantineSince === null ? 0 : Math.max(0, Date.now() - quarantineSince),
      maxConcurrency: config.maxConcurrency,
      active: scheduler.activeCount,
      upstreamActive,
      queueDepth: scheduler.queueDepth,
      circuit: breaker.snapshot(),
      counters: { ...counters },
      byPath: { ...byPath },
      queueWaitMs: queueWaitWindow.stats(),
      upstreamMs: upstreamWindow.stats(),
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
      },
    };
  }

  function proxyProbe(path: string, requestId: string, res: http.ServerResponse) {
    counters.probes++;
    const target = new URL(path, upstreamBase);
    const proxyReq = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'https:' ? 443 : 80),
      path: target.pathname + target.search,
      method: 'GET',
      headers: { 'X-Request-Id': requestId },
      timeout: config.probeTimeoutMs,
    }, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode ?? 502, {
        'Content-Type': String(upstreamRes.headers['content-type'] || 'application/json'),
        'Cache-Control': 'no-store',
        'X-Request-Id': requestId,
      });
      upstreamRes.pipe(res);
    });
    proxyReq.on('timeout', () => {
      proxyReq.destroy(new Error('probe timeout'));
    });
    proxyReq.on('error', () => {
      writeJson(res, 503, { error: 'Upstream Ollama unreachable.', code: 'OLLAMA_UNAVAILABLE', requestId }, {
        'Retry-After': '5',
        'X-Request-Id': requestId,
      });
    });
    proxyReq.end();
  }

  async function probeUpstreamAlive(): Promise<boolean> {
    return new Promise((resolve) => {
      const target = new URL('/api/tags', upstreamBase);
      const r = transport.request({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: '/api/tags',
        method: 'GET',
        timeout: config.probeTimeoutMs,
      }, (resp) => {
        resp.resume();
        resolve((resp.statusCode ?? 500) < 500);
      });
      r.on('timeout', () => { r.destroy(); resolve(false); });
      r.on('error', () => resolve(false));
      r.end();
    });
  }

  function authorize(req: http.IncomingMessage, path: string, requestId: string, res: http.ServerResponse): boolean {
    if (!config.authToken || path === '/healthz' || path === '/readyz') return true;
    const provided = req.headers['x-inframind-gateway-token'];
    if (constantTimeEquals(config.authToken, typeof provided === 'string' ? provided : undefined)) return true;
    counters.unauthorized++;
    writeJson(res, 401, { error: 'Gateway authentication required.', code: 'GATEWAY_UNAUTHORIZED', requestId }, {
      'X-Request-Id': requestId,
    });
    return false;
  }

  async function handleInference(req: http.IncomingMessage, res: http.ServerResponse, path: string, requestId: string) {
    const priority = priorityFrom(req, path);
    if (scheduler.isDraining) {
      counters.rejectedDraining++;
      writeJson(res, 503, { error: 'Inference gateway is shutting down.', code: 'GATEWAY_DRAINING', requestId }, {
        'Retry-After': '5',
        'X-Request-Id': requestId,
      });
      return;
    }
    if (isCoolingDown()) {
      counters.rejectedCooldown++;
      const retry = Math.max(1, Math.ceil((config.startupCooldownMs - (Date.now() - startedAt)) / 1000));
      writeJson(res, 503, { error: 'Inference gateway is warming up.', code: 'GATEWAY_COOLDOWN', requestId }, {
        'Retry-After': String(retry),
        'X-Request-Id': requestId,
      });
      return;
    }
    if (upstreamQuarantined) {
      counters.rejectedQuarantined++;
      writeJson(res, 503, {
        error: 'Previous upstream inference has not confirmed termination.',
        code: 'GATEWAY_UPSTREAM_LINGERING',
        requestId,
      }, {
        'Retry-After': '5',
        'X-Request-Id': requestId,
      });
      return;
    }

    let body: Buffer;
    try {
      body = await readBody(req, config.maxBodyBytes);
    } catch (err) {
      const code = err instanceof GatewayRejectError ? err.code : 'INVALID_BODY';
      const status = err instanceof GatewayRejectError ? err.status : 400;
      writeJson(res, status, { error: 'Invalid request body.', code, requestId }, { 'X-Request-Id': requestId });
      return;
    }

    const clientAbort = new AbortController();
    const onClientClose = () => {
      if (!res.writableEnded) clientAbort.abort();
    };
    res.once('close', onClientClose);

    let lease;
    try {
      lease = await scheduler.acquire(priority, clientAbort.signal);
    } catch (err) {
      res.removeListener('close', onClientClose);
      if (err instanceof GatewayRejectError) {
        if (err.code === 'GATEWAY_QUEUE_FULL') counters.rejectedQueueFull++;
        else if (err.code === 'GATEWAY_QUEUE_TIMEOUT') counters.rejectedQueueTimeout++;
        else if (err.code === 'GATEWAY_DRAINING') counters.rejectedDraining++;
        else if (err.code === 'CLIENT_CANCELLED') counters.cancelled++;
        logEvent('warn', 'gateway_rejected', {
          requestId, path, priority, code: err.code, status: err.status,
          queueDepth: scheduler.queueDepth, active: scheduler.activeCount,
        });
        if (!res.destroyed && !res.writableEnded) {
          writeJson(res, err.status, { error: err.message, code: err.code, requestId }, {
            'Retry-After': String(err.retryAfterSeconds),
            'X-Request-Id': requestId,
          });
        }
        return;
      }
      throw err;
    }

    // Fail closed if upstream became quarantined while this request waited in queue.
    if (upstreamQuarantined) {
      res.removeListener('close', onClientClose);
      lease.release();
      counters.rejectedQuarantined++;
      writeJson(res, 503, {
        error: 'Previous upstream inference has not confirmed termination.',
        code: 'GATEWAY_UPSTREAM_LINGERING',
        requestId,
      }, {
        'Retry-After': '5',
        'X-Request-Id': requestId,
      });
      return;
    }

    // Check circuit breaker at admission time (after queuing) so queued requests fail fast
    // if upstream went down while they were waiting.
    const gate = breaker.allow();
    if (!gate.allowed) {
      res.removeListener('close', onClientClose);
      lease.release();
      counters.rejectedCircuitOpen++;
      const retry = breaker.retryAfterSeconds();
      logEvent('warn', 'gateway_circuit_open', { requestId, path, priority, state: gate.state, retryAfter: retry });
      writeJson(res, 503, { error: 'Upstream Ollama circuit breaker is open.', code: 'GATEWAY_CIRCUIT_OPEN', requestId }, {
        'Retry-After': String(retry),
        'X-Request-Id': requestId,
      });
      return;
    }

    counters.admitted++;
    byPath[path] = (byPath[path] ?? 0) + 1;
    queueWaitWindow.push(lease.queueWaitMs);
    const upstreamStarted = performance.now();
    const timeoutMs = path === '/api/embed' ? config.embedTimeoutMs : config.upstreamTimeoutMs;
    const target = new URL(path, upstreamBase);

    await new Promise<void>((resolve) => {
      let settled = false;
      let upstreamTimedOut = false;
      let clientCancelled = false;
      let bytesSentToUpstream = false;
      let enteredQuarantine = false;
      let upstreamStatus: number | undefined;
      let cancelGraceTimer: NodeJS.Timeout | undefined;
      let lingeringHardCapTimer: NodeJS.Timeout | undefined;
      let cooldownTimer: NodeJS.Timeout | undefined;
      let upstreamResRef: http.IncomingMessage | undefined;

      upstreamActive++;

      const notifyClientTimeout = () => {
        if (!res.headersSent && !res.destroyed) {
          writeJson(res, 503, { error: 'Upstream Ollama timed out.', code: 'OLLAMA_TIMEOUT', requestId }, {
            'Retry-After': '5',
            'X-Request-Id': requestId,
          });
        } else if (!res.destroyed && !res.writableEnded) {
          res.destroy();
        }
      };

      const enterQuarantine = (reason: 'cancelled' | 'timeout') => {
        if (settled || enteredQuarantine) return;
        enteredQuarantine = true;
        upstreamQuarantined = true;
        quarantineSince = Date.now();
        counters.upstreamLingering++;
        counters.upstreamQuarantines++;
        logEvent('warn', 'gateway_upstream_quarantined', {
          requestId, path, priority, reason,
          cancelGraceMs: config.cancelGraceMs,
          lingeringHardCapMs: config.lingeringHardCapMs,
          queueDepth: scheduler.queueDepth,
        });
        if (reason === 'timeout') notifyClientTimeout();
        else if (!res.headersSent && !res.destroyed) {
          writeJson(res, 503, {
            error: 'Upstream cancellation did not confirm termination.',
            code: 'GATEWAY_UPSTREAM_LINGERING',
            requestId,
          }, { 'Retry-After': '5', 'X-Request-Id': requestId });
        } else if (!res.destroyed && !res.writableEnded) {
          res.destroy();
        }
        // Fail closed: keep the slot held until upstream actually closes.
        // If it exceeds lingeringHardCapMs, force the circuit breaker OPEN and keep quarantine active.
        lingeringHardCapTimer ??= setTimeout(() => {
          if (settled) return;
          quarantineEscalated = true;
          breaker.forceOpen();
          logEvent('error', 'gateway_upstream_quarantine_escalated', {
            requestId, path, priority, reason,
            quarantineAgeMs: quarantineSince === null ? 0 : Math.max(0, Date.now() - quarantineSince),
          });
        }, config.lingeringHardCapMs);
        lingeringHardCapTimer.unref?.();
      };

      const releaseLeaseWithCooldown = (holdCooldownMs: number) => {
        if (holdCooldownMs <= 0) {
          lease!.release();
          resolve();
          return;
        }
        counters.cancelCooldowns++;
        cancelCooldownUntil = Date.now() + holdCooldownMs;
        logEvent('info', 'gateway_cancel_cooldown', { requestId, path, priority, cooldownMs: holdCooldownMs });
        cooldownTimer = setTimeout(() => {
          cancelCooldownUntil = 0;
          lease!.release();
          resolve();
        }, holdCooldownMs);
        cooldownTimer.unref?.();
      };

      const finish = (outcome: 'completed' | 'failed' | 'cancelled' | 'timeout', lingering = false) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        clearTimeout(cancelGraceTimer);
        clearTimeout(lingeringHardCapTimer);
        clearTimeout(cooldownTimer);
        res.removeListener('close', onAbortUpstream);
        res.removeListener('close', onClientClose);
        upstreamActive = Math.max(0, upstreamActive - 1);
        if (enteredQuarantine) {
          upstreamQuarantined = false;
          quarantineSince = null;
          quarantineEscalated = false;
          logEvent('info', 'gateway_upstream_quarantine_cleared', { requestId, path, priority, outcome });
        }
        const upstreamMs = Math.max(0, performance.now() - upstreamStarted);
        upstreamWindow.push(upstreamMs);
        if (lingering && !enteredQuarantine) counters.upstreamLingering++;
        if (outcome === 'completed') {
          counters.completed++;
          breaker.recordSuccess(gate.isProbe);
        } else if (outcome === 'cancelled') {
          counters.cancelled++;
          breaker.releaseProbe(gate.isProbe);
        } else if (outcome === 'timeout') {
          counters.timedOutUpstream++;
          counters.failed++;
          breaker.recordFailure(gate.isProbe);
        } else {
          counters.failed++;
          breaker.recordFailure(gate.isProbe);
        }
        logEvent(outcome === 'completed' ? 'info' : 'warn', 'gateway_inference', {
          requestId, path, priority, outcome,
          status: upstreamStatus,
          queueWaitMs: Math.round(lease!.queueWaitMs * 100) / 100,
          upstreamMs: Math.round(upstreamMs * 100) / 100,
          lingering: lingering || enteredQuarantine,
          circuit: breaker.currentState(),
          queueDepth: scheduler.queueDepth,
        });
        // Aborting a client HTTP socket does not instantly stop Ollama CPU execution.
        // Hold the slot for cancelCooldownMs when an active upstream request is aborted or times out.
        const applyCooldown = (outcome === 'cancelled' || outcome === 'timeout') && bytesSentToUpstream && !scheduler.isDraining;
        releaseLeaseWithCooldown(applyCooldown ? config.cancelCooldownMs : 0);
      };

      const proxyReq = transport.request({
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || (target.protocol === 'https:' ? 443 : 80),
        path: target.pathname + target.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(body.length),
          'X-Request-Id': requestId,
        },
      }, (upstreamRes) => {
        upstreamResRef = upstreamRes;
        upstreamStatus = upstreamRes.statusCode ?? 502;
        if (!clientCancelled && !res.destroyed && !res.writableEnded) {
          res.writeHead(upstreamStatus, {
            'Content-Type': String(upstreamRes.headers['content-type'] || 'application/x-ndjson'),
            'Cache-Control': 'no-store, no-transform',
            'X-Accel-Buffering': 'no',
            'X-Request-Id': requestId,
            'X-InfraMind-Queue-Wait-Ms': String(Math.round(lease!.queueWaitMs)),
          });
          res.flushHeaders();
        }
        upstreamRes.on('data', (chunk: Buffer) => {
          if (!clientCancelled && !res.destroyed && !res.writableEnded) {
            res.write(chunk);
          }
        });
        upstreamRes.on('end', () => {
          if (!res.destroyed && !res.writableEnded) res.end();
          if (clientCancelled) {
            finish('cancelled');
          } else if (upstreamTimedOut) {
            finish('timeout');
          } else if (upstreamStatus && upstreamStatus >= 500) {
            finish('failed');
          } else {
            finish('completed');
          }
        });
        upstreamRes.on('error', () => {
          if (!res.destroyed && !res.writableEnded) res.destroy();
          if (clientCancelled) finish('cancelled');
          else if (upstreamTimedOut) finish('timeout');
          else finish('failed');
        });
        upstreamRes.on('close', () => {
          // Ensure slot releases even if upstream closed without emitting 'end'.
          if (clientCancelled) finish('cancelled');
          else if (upstreamTimedOut) finish('timeout');
          else if (upstreamRes.complete && (!upstreamStatus || upstreamStatus < 500)) finish('completed');
          else finish('failed');
        });
      });

      const hardTimer = setTimeout(() => {
        if (settled || clientCancelled) return;
        upstreamTimedOut = true;
        proxyReq.destroy();
        upstreamResRef?.destroy();
        notifyClientTimeout();
        // Do NOT blindly release the slot after cancelGraceMs: fail closed into quarantine
        // until the upstream socket confirms close.
        cancelGraceTimer ??= setTimeout(() => enterQuarantine('timeout'), config.cancelGraceMs);
      }, timeoutMs);

      const onAbortUpstream = () => {
        if (settled || res.writableEnded) return;
        clientCancelled = true;
        proxyReq.destroy();
        upstreamResRef?.destroy();
        // Do NOT release the slot immediately or blindly on grace expiry; enter fail-closed quarantine
        // if upstream has not confirmed close within cancelGraceMs.
        cancelGraceTimer ??= setTimeout(() => enterQuarantine('cancelled'), config.cancelGraceMs);
      };

      proxyReq.on('close', () => {
        // When aborted before headers arrive, destroy() emits 'close' without 'error' in Node 22.
        if (settled || upstreamResRef) return;
        if (clientCancelled) finish('cancelled');
        else if (upstreamTimedOut) finish('timeout');
      });

      proxyReq.on('error', () => {
        if (clientCancelled) {
          finish('cancelled');
          return;
        }
        if (upstreamTimedOut) {
          finish('timeout');
          return;
        }
        if (!res.headersSent && !res.destroyed) {
          writeJson(res, 503, { error: 'Upstream Ollama is unavailable.', code: 'OLLAMA_UNAVAILABLE', requestId }, {
            'Retry-After': '5',
            'X-Request-Id': requestId,
          });
        } else if (!res.destroyed && !res.writableEnded) {
          res.destroy();
        }
        finish('failed');
      });

      res.once('close', onAbortUpstream);
      if (clientAbort.signal.aborted) {
        onAbortUpstream();
        return;
      }
      bytesSentToUpstream = true;
      proxyReq.write(body);
      proxyReq.end();
    });
  }

  const server = http.createServer(async (req, res) => {
    const requestId = requestIdFrom(req);
    const parsedUrl = new URL(req.url || '/', 'http://gateway.local');
    const path = parsedUrl.pathname;

    if (!authorize(req, path, requestId, res)) return;

    if (req.method === 'GET' && path === '/healthz') {
      const ok = !scheduler.isDraining;
      writeJson(res, ok ? 200 : 503, { ready: ok, draining: scheduler.isDraining, active: scheduler.activeCount });
      return;
    }
    if (req.method === 'GET' && path === '/readyz') {
      const circuit = breaker.currentState();
      const upstream = !scheduler.isDraining && !upstreamQuarantined && circuit !== 'OPEN' ? await probeUpstreamAlive() : false;
      const ready = !scheduler.isDraining && !isCoolingDown() && !upstreamQuarantined && circuit !== 'OPEN' && upstream;
      writeJson(res, ready ? 200 : 503, {
        ready,
        draining: scheduler.isDraining,
        coolingDown: isCoolingDown(),
        cancelCooldownActive: isCancelCoolingDown(),
        upstreamQuarantined,
        quarantineEscalated,
        circuit,
        upstream,
      });
      return;
    }
    if (req.method === 'GET' && path === '/metrics') {
      writeJson(res, 200, metricsSnapshot());
      return;
    }
    if (req.method === 'GET' && PROBE_PATHS.has(path)) {
      proxyProbe(path, requestId, res);
      return;
    }
    if (req.method === 'POST' && INFERENCE_PATHS.has(path)) {
      try {
        await handleInference(req, res, path, requestId);
      } catch {
        writeJson(res, 500, { error: 'Internal gateway error.', code: 'GATEWAY_ERROR', requestId }, {
          'X-Request-Id': requestId,
        });
      }
      return;
    }
    counters.denied++;
    writeJson(res, 403, { error: 'Route is not permitted by the inference gateway.', code: 'GATEWAY_ROUTE_DENIED', requestId }, {
      'X-Request-Id': requestId,
    });
  });

  // Never allow keep-alive sockets or slow headers to pin the gateway indefinitely.
  server.headersTimeout = 30_000;
  server.requestTimeout = 0; // Streaming responses run up to upstreamTimeoutMs.

  const shutdown = async () => {
    logEvent('info', 'gateway_draining', { active: scheduler.activeCount, queueDepth: scheduler.queueDepth });
    scheduler.beginDrain();
    server.closeIdleConnections?.();
    const idle = await scheduler.waitForIdle(config.drainTimeoutMs);
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    logEvent('info', 'gateway_stopped', { idle, remainingActive: scheduler.activeCount });
    return idle;
  };

  return { server, scheduler, breaker, shutdown, metricsSnapshot };
}
