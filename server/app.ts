import { spaceRoutes } from './spaces.js';
import { clerkAuth, visitorBoundary } from './clerk.js';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import type { ErrorRequestHandler } from 'express';
import mongoose from 'mongoose';
import multer from 'multer';
import { account, adminRoutes, authRoutes, requireAccount } from './auth.js';
import { HttpError } from './config.js';
import type { Config } from './config.js';
import { incidentRoutes } from './incidents.js';
import { knowledgeRoutes, visibleDocuments } from './knowledge.js';
import { Document, Incident } from './models.js';
import { observabilityRoutes } from './observability.js';
import { Ollama } from './ollama.js';
import { Retrieval } from './retrieval.js';
import { currentRequestId, identifyRequest, logEvent } from './request-context.js';
import { conversationRoutes, workflowRoutes } from './workflows.js';

export function createApp(config: Config) {
  const app = express();
  if (config.trustedProxy) app.set('trust proxy', config.trustedProxy);
  const ai = new Ollama(config);
  const retrieval = new Retrieval(ai, config.embed, config.topK);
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
    res.set('Cache-Control', 'no-store, no-transform');
    const origin = req.get('origin');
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
  api.get('/healthz', (_req, res) => {
    const ready = mongoose.connection.readyState === 1;
    res.status(ready ? 200 : 503).json({ ready });
  });
  api.get('/readyz', async (_req, res) => {
    const database = mongoose.connection.readyState === 1;
    const health = database ? await ai.health() : null;
    const models = Boolean(health?.chatReady && health.embeddingReady);
    res.status(database && models ? 200 : 503).json({ ready: database && models, database, models });
  });
  api.get('/sign-in', (_req, res) => { res.json({ publishableKey: clerk?.key }); });
  api.use('/demo', workflowRoutes(ai, retrieval, config.embed, config.searchKey, true));
  if (clerk) api.use(clerkAuth(clerk), visitorBoundary);
  api.use('/auth', authRoutes(Boolean(config.publicOrigin)));
  api.use(requireAccount);
  api.get('/health', async (_req, res) => {
    res.json({
      database: mongoose.connection.readyState === 1, ...await ai.health(), busy: ai.busy,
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
  api.use('/spaces', spaceRoutes(ai));
  api.use('/spaces/:spaceId/files', knowledgeRoutes(ai, config.embed, true));
  api.use('/documents', knowledgeRoutes(ai, config.embed));
  api.use('/incidents', incidentRoutes);
  api.use('/conversations', conversationRoutes);
  api.use('/observability', observabilityRoutes);
  api.use('/admin', adminRoutes);
  api.use(workflowRoutes(ai, retrieval, config.embed, config.searchKey));
  api.use((_req, res) => { res.status(404).json({ error: 'Unknown API endpoint.', code: 'NOT_FOUND', requestId: currentRequestId() }); });
  app.use('/api', api);

  if (existsSync(resolve(dist, 'index.html'))) {
    app.use(express.static(dist));
    app.get(/.*/, (_req, res) => { res.sendFile(resolve(dist, 'index.html')); });
  }

  const errors: ErrorRequestHandler = (error, _req, res, _next) => {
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
      send(error.status, error.message, error.code ?? 'REQUEST_REJECTED');
    } else if (error instanceof multer.MulterError) {
      const fileTooLarge = error.code === 'LIMIT_FILE_SIZE';
      send(fileTooLarge ? 413 : 400, fileTooLarge ? 'File exceeds 5 MB.' : 'Invalid multipart upload.', 'UPLOAD_REJECTED');
    } else if (error?.type === 'entity.too.large') {
      send(413, 'Request body is too large.', 'PAYLOAD_TOO_LARGE');
    } else if (error?.type === 'entity.parse.failed') {
      send(400, 'Invalid JSON.', 'INVALID_JSON');
    } else if (error?.code === 11000) {
      send(409, 'A matching record already exists.', 'DUPLICATE');
    } else {
      send(500, 'Operation failed. Share the request ID with your administrator.', 'INTERNAL_ERROR');
    }
  };
  app.use(errors);
  return app;
}
