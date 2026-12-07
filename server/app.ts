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
import { conversationRoutes, workflowRoutes } from './workflows.js';

export function createApp(config: Config) {
  const app = express();
  const ai = new Ollama(config);
  const retrieval = new Retrieval(ai, config.embed);
  const dist = resolve('dist');

  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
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
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && !permitted) {
      throw new HttpError(403, 'This request origin is not allowed.');
    }
    next();
  });
  api.use(express.json({ limit: '2mb' }));
  api.get('/healthz', (_req, res) => {
    const ready = mongoose.connection.readyState === 1;
    res.status(ready ? 200 : 503).json({ ready });
  });
  api.use('/auth', authRoutes(Boolean(config.publicOrigin)));
  api.use(requireAccount);
  api.get('/health', async (_req, res) => {
    res.json({
      database: mongoose.connection.readyState === 1, ...await ai.health(), busy: ai.busy,
      model: config.chat, embedding: config.embed,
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
  api.use('/documents', knowledgeRoutes(ai, config.embed));
  api.use('/incidents', incidentRoutes);
  api.use('/conversations', conversationRoutes);
  api.use('/observability', observabilityRoutes);
  api.use('/admin', adminRoutes);
  api.use(workflowRoutes(ai, retrieval, config.embed));
  api.use((_req, res) => { res.status(404).json({ error: 'Unknown API endpoint.' }); });
  app.use('/api', api);

  if (existsSync(resolve(dist, 'index.html'))) {
    app.use(express.static(dist));
    app.get(/.*/, (_req, res) => { res.sendFile(resolve(dist, 'index.html')); });
  }

  const errors: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
    } else if (error instanceof multer.MulterError) {
      const fileTooLarge = error.code === 'LIMIT_FILE_SIZE';
      res.status(fileTooLarge ? 413 : 400).json({ error: fileTooLarge ? 'File exceeds 5 MB.' : 'Invalid multipart upload.' });
    } else if (error.type === 'entity.too.large') {
      res.status(413).json({ error: 'Request body is too large.' });
    } else if (error.type === 'entity.parse.failed') {
      res.status(400).json({ error: 'Invalid JSON.' });
    } else if (error.code === 11000) {
      res.status(409).json({ error: 'A matching record already exists.' });
    } else {
      console.error('Unexpected API failure:', error.name);
      res.status(500).json({ error: 'Operation failed. Check the API logs.' });
    }
  };
  app.use(errors);
  return app;
}
