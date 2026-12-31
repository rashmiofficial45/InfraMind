import { spaceRoutes } from './spaces.js';
import { clerkAuth, visitorBoundary } from './clerk.js';
import { existsSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { account, adminRoutes, authRoutes, requireAccount, setActiveRateLimiter } from './auth.js';
import { HttpError } from './config.js';
import type { Config } from './config.js';
import { incidentRoutes } from './incidents.js';
import { knowledgeRoutes, visibleDocuments } from './knowledge.js';
import { Document, Incident } from './models.js';
import { EmbeddingCache } from './embedding-cache.js';
import { IngestionQueueProducer } from './ingestion-queue.js';
import { createObservabilityRoutes } from './observability.js';
import { Ollama } from './ollama.js';
import { DistributedRateLimiter } from './rate-limit.js';
import { RedisEmbeddingCache } from './redis-cache.js';
import { RedisClient } from './redis-client.js';
import { Retrieval } from './retrieval.js';
import { currentRequestId, identifyRequest, logEvent } from './request-context.js';
import { conversationRoutes, workflowRoutes } from './workflows.js';

export interface AppOptions {
  isShuttingDown?: () => boolean;
  redisClient?: RedisClient;
  ingestionQueue?: IngestionQueueProducer;
}

export function createApp(config: Config, options: AppOptions = {}) {
  const app = express();
  if (config.trustedProxy) app.set('trust proxy', config.trustedProxy);
  const ai = new Ollama(config);
  const redisClient = options.redisClient ?? (config.redisEnabled && config.redisUrl
    ? new RedisClient({
        url: config.redisUrl,
        username: config.redisUsername,
        password: config.redisPassword,
        commandTimeoutMs: config.redisCommandTimeoutMs,
        enabled: config.redisEnabled,
      })
    : undefined);
  if (redisClient && !options.redisClient) {
    void redisClient.connect();
  }
  const redisL2 = redisClient
    ? new RedisEmbeddingCache(redisClient, {
        ttlMs: config.embedL2TtlMs,
        leaseMs: config.embedL2LeaseMs,
        leaseWaitMs: config.embedL2LeaseWaitMs,
        enableLease: config.embedL2LeaseEnabled,
      })
    : undefined;
  const rateLimiter = new DistributedRateLimiter(redisClient);
  setActiveRateLimiter(rateLimiter);
  app.locals.redisClient = redisClient;
  const ingestionQueue = options.ingestionQueue ?? (config.queueEnabled && config.redisQueueUrl
    ? new IngestionQueueProducer(config)
    : undefined);
  if (ingestionQueue && !options.ingestionQueue) {
    void ingestionQueue.connect();
  }
  app.locals.ingestionQueue = ingestionQueue;
  const embedCache = new EmbeddingCache({
    enabled: config.embedCacheEnabled,
    maxEntries: config.embedCacheMaxEntries,
    maxBytes: config.embedCacheMaxBytes,
    ttlMs: config.embedCacheTtlMs,
    l2: redisL2,
  });
  app.locals.embedCache = embedCache;
  const retrieval = new Retrieval(ai, config.embed, config.topK, embedCache);
  const dist = resolve('dist');

  const clerk = config.clerk;
  // Clerk Protect runs a worker and connects to its own hosts on multiple ports.
  const provider = clerk ? ' ' + clerk.issuer + ' https://challenges.cloudflare.com' : '';
  const protect = clerk ? ' https://*.protect.clerk.com' : '';
  const csp = [
    "default-src 'self'",
    `script-src 'self'${provider}${protect}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data:${clerk ? ' https://img.clerk.com' : ''}`,
    `connect-src 'self'${provider}${clerk ? ' https://*.protect.clerk.com:*' : ''}`,
    `frame-src 'self'${provider}${protect}`,
    `worker-src 'self'${clerk ? ' blob:' : ''}`,
    "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'",
  ].join('; ');
  app.disable('x-powered-by');
  app.use(identifyRequest);
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
      'Content-Security-Policy': csp,
    });
    if (config.publicOrigin) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  const api = express.Router();
  api.use((req, res, next) => {
    // Keep private responses out of caches and discourage intermediaries from transforming
    // streamed events.
    res.set('Cache-Control', 'no-store, no-transform');
    const origin = req.get('origin');
    // In local development, require the same host and port. A different loopback port can belong
    // to a different app.
    const permitted = config.publicOrigin
      ? origin === config.publicOrigin
      : Boolean(origin && origin === `http://${req.get('host')}`
        && /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin));
    const writes = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (writes && (origin ? !permitted : req.get('sec-fetch-site') === 'cross-site')) {
      throw new HttpError(403, 'This request origin is not allowed.', 'ORIGIN_DENIED');
    }
    next();
  });
  api.use(express.json({ limit: '2mb' }));
  // Keep the frequent database probe independent of Ollama. Readiness additionally checks that
  // both configured models are available.
  api.get('/healthz', (_req, res) => {
    const ready = mongoose.connection.readyState === 1;
    res.status(ready ? 200 : 503).json({ ready });
  });
  api.get('/readyz', async (_req, res) => {
    const database = mongoose.connection.readyState === 1;
    if (options.isShuttingDown?.()) {
      res.status(503).json({ ready: false, database, models: false, draining: true });
      return;
    }
    const health = database ? await ai.health() : null;
    const models = Boolean(health?.chatReady && health.embeddingReady);
    res.status(database && models ? 200 : 503).json({ ready: database && models, database, models });
  });
  api.get('/sign-in', (_req, res) => { res.json({ publishableKey: clerk?.key }); });
  // The demo runs before authentication. Its router must resolve presets against the public corpus
  // without relying on a visitor’s workspace permissions.
  api.use('/demo', workflowRoutes(ai, retrieval, config.embed, config.searchKey, true));
  if (clerk) api.use(clerkAuth(clerk), visitorBoundary);
  api.use('/auth', authRoutes(Boolean(config.publicOrigin)));
  api.use(requireAccount);
  api.get('/health', async (_req, res) => {
    res.json({
      database: mongoose.connection.readyState === 1, ...await ai.health(), busy: ai.busy,
      redis: redisClient ? { enabled: redisClient.enabled, ready: redisClient.isReady() } : { enabled: false, ready: false },
      queue: ingestionQueue ? { enabled: true, ready: ingestionQueue.isReady() } : { enabled: false, ready: false },
      model: config.chat, embedding: config.embed, searchProvider: config.searchKey ? 'Brave Search' : 'Wikipedia',
    });
  });
  api.get('/overview', async (req, res) => {
    const [counts, openIncidents] = await Promise.all([
      Document.aggregate([
        { $match: { status: 'ready', ...visibleDocuments(account(req).role) } },
        { $group: { _id: null, documents: { $sum: 1 }, chunks: { $sum: '$parts' } } },
      ]),
      Incident.countDocuments({ status: { $ne: 'Resolved' } }),
    ]);
    res.json({ documents: counts[0]?.documents ?? 0, chunks: counts[0]?.chunks ?? 0, openIncidents });
  });
  api.use('/spaces', spaceRoutes(ai, spaceId => void embedCache.invalidateScope(`space:${spaceId}`)));
  api.use('/spaces/:spaceId/files', knowledgeRoutes(ai, config.embed, true, ingestionQueue));
  api.use('/documents', knowledgeRoutes(ai, config.embed, false, ingestionQueue));
  api.use('/incidents', incidentRoutes);
  api.use('/conversations', conversationRoutes);
  const getIngestionStats = ingestionQueue ? async () => {
    const [counts, redisQueue, worker] = await Promise.all([
      ingestionQueue.getCounts(),
      ingestionQueue.getRedisHealth(),
      config.workerMetricsUrl
        ? fetch(config.workerMetricsUrl, { signal: AbortSignal.timeout(1500) }).then(r => r.ok ? r.json() : null).catch(() => null)
        : Promise.resolve(null),
    ]);
    return {
      producer: ingestionQueue.getStats(),
      queue: counts,
      redisQueue,
      worker: worker && typeof worker === 'object' ? (worker as { worker?: unknown }).worker ?? null : null,
    };
  } : undefined;
  api.use('/observability', createObservabilityRoutes(
    () => embedCache.getStats(),
    () => rateLimiter.getStats(),
    redisL2 ? () => redisL2.refreshRedisInfo() : undefined,
    getIngestionStats,
  ));
  api.use('/admin', adminRoutes);
  api.use(workflowRoutes(ai, retrieval, config.embed, config.searchKey));
  // Terminate unknown API paths here so the browser fallback cannot turn a missing endpoint into a
  // successful HTML response.
  api.use((_req, res) => { res.status(404).json({ error: 'Unknown API endpoint.', code: 'NOT_FOUND', requestId: currentRequestId() }); });
  app.use('/api', api);

  if (existsSync(resolve(dist, 'index.html'))) {
    const distDir = resolve(dist);
    const assetsDir = resolve(distDir, 'assets');
    // Expose only security.txt explicitly; keep express.static ignoring arbitrary dotfiles.
    const securityTxt = resolve(distDir, '.well-known', 'security.txt');
    if (existsSync(securityTxt)) {
      app.get('/.well-known/security.txt', (_req, res) => {
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.type('text/plain; charset=utf-8').sendFile(securityTxt, { dotfiles: 'allow' });
      });
    }
    app.use(express.static(distDir, {
      setHeaders(res, filePath) {
        if (filePath.startsWith(assetsDir + sep)) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        } else if (filePath.endsWith('.html')) {
          res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
        } else {
          res.setHeader('Cache-Control', 'public, max-age=86400');
        }
      },
    }));
    // Never mask missing static files or source maps as HTTP 200 HTML.
    app.get(/.*/, (req, res) => {
      if (req.path.startsWith('/assets/') || /\.(?:map|m?js|css|ico|json|webmanifest|txt|xml|webp|png|jpe?g|gif|svg|woff2?)$/i.test(req.path)) {
        res.status(404).type('text/plain').send('Not found.');
        return;
      }
      res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      res.sendFile(resolve(distDir, 'index.html'));
    });
  }

  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
    // Once streaming begins, appending a JSON error would corrupt the event stream. Closing lets
    // the client detect a missing terminal event.
    if (res.headersSent) {
      logEvent('error', 'response_interrupted');
      if (!res.destroyed && !res.writableEnded) res.destroy();
      return;
    }
    function send(status: number, error: string, code: string) {
      if (status >= 500) logEvent('error', 'api_failure', { status, code });
      res.status(status).json({ error, code, requestId: currentRequestId() });
    }
    if (error instanceof HttpError) {
      if (error.retryAfter) res.setHeader('Retry-After', String(error.retryAfter));
      send(error.status, error.message, error.code ?? 'REQUEST_REJECTED');
    } else if (error instanceof multer.MulterError) {
      const fileTooLarge = error.code === 'LIMIT_FILE_SIZE';
      send(fileTooLarge ? 413 : 400, fileTooLarge ? 'File exceeds 5 MB.' : 'Invalid multipart upload.', 'UPLOAD_REJECTED');
    } else if (error?.type === 'entity.too.large') {
      send(413, 'Request body is too large.', 'PAYLOAD_TOO_LARGE');
    } else if (error?.type === 'entity.parse.failed') {
      send(400, 'Invalid JSON.', 'INVALID_JSON');
    } else if (error?.code === 11000) {
      // Duplicate-key errors can contain the conflicting value. Expose only the conflict category.
      send(409, 'A matching record already exists.', 'DUPLICATE');
    } else {
      send(500, 'Operation failed. Share the request ID with your administrator.', 'INTERNAL_ERROR');
    }
  };
  app.use(errors);
  return app;
}
