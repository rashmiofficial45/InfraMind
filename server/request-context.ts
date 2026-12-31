import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

const requestContext = new AsyncLocalStorage<string>();

export const currentRequestId = () => requestContext.getStore();

export function runWithRequestId<T>(requestId: string, fn: () => T): T {
  return requestContext.run(requestId, fn);
}

type LogValue = string | number | boolean | undefined;
export function logEvent(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, LogValue> = {}) {
  console[level](JSON.stringify({ event, requestId: currentRequestId(), ...fields }));
}

export const identifyRequest: RequestHandler = (req, res, next) => {
  // Generate IDs on the server so log values cannot carry client-supplied data.
  const requestId = randomUUID();
  res.setHeader('X-Request-Id', requestId);
  const start = performance.now();
  const api = req.path === '/api' || req.path.startsWith('/api/');
  const probe = req.path === '/api/healthz' || req.path === '/api/readyz';
  // The close event also fires for dropped connections. Check writableFinished before reporting a
  // status, since an interrupted stream may already have sent HTTP 200.
  if (api) res.once('close', () => {
    if (probe && res.writableFinished && res.statusCode < 400) return;
    const route = typeof req.route?.path === 'string' ? req.route.path : undefined;
    logEvent(res.statusCode >= 500 ? 'warn' : 'info', 'http_request', {
      requestId, method: req.method, route, status: res.writableFinished ? res.statusCode : undefined,
      completed: res.writableFinished, latencyMs: Math.round(performance.now() - start),
    });
  });
  requestContext.run(requestId, next);
};
