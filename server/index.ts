import { setTimeout as delay } from 'node:timers/promises';
import mongoose from 'mongoose';
import { createApp } from './app.js';
import { bootstrapAdmin } from './auth.js';
import { readConfig } from './config.js';
import { IngestionQueueProducer } from './ingestion-queue.js';
import { reconcileDocuments } from './knowledge.js';
import { Document, Session, Space, SpaceFile, User } from './models.js';
import { RedisClient } from './redis-client.js';
import { logEvent } from './request-context.js';

const config = readConfig();
mongoose.set('bufferCommands', false);

const startupAbort = new AbortController();
let shuttingDown = false;
const stopStartup = () => {
  shuttingDown = true;
  startupAbort.abort();
};
process.once('SIGINT', stopStartup);
process.once('SIGTERM', stopStartup);

async function connectWithRetry(uri: string, maxAttempts = 5) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    startupAbort.signal.throwIfAborted();
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
      return;
    } catch (error) {
      if (attempt === maxAttempts || startupAbort.signal.aborted) throw error;
      // Exponential backoff (500 ms -> 1 s -> 2 s -> 4 s, capped at 8 s) without logging the URI.
      const waitMs = Math.min(8000, 500 * 2 ** (attempt - 1));
      logEvent('warn', 'startup_mongo_retry', {
        attempt,
        maxAttempts,
        waitMs,
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      await delay(waitMs, undefined, { signal: startupAbort.signal });
    }
  }
}

try {
  await connectWithRetry(config.uri);
  // Wait for unique indexes before creating the first admin. Reconcile interrupted indexing jobs
  // before requests can observe their state.
  await Promise.all([User.init(), Session.init(), Document.init(), Space.init(), SpaceFile.init()]);
  await bootstrapAdmin();
  await reconcileDocuments(config.queueEnabled);
  if (shuttingDown) {
    await mongoose.disconnect();
  } else {
    process.removeListener('SIGINT', stopStartup);
    process.removeListener('SIGTERM', stopStartup);

    const redisClient = config.redisEnabled && config.redisUrl
      ? new RedisClient({
          url: config.redisUrl,
          username: config.redisUsername,
          password: config.redisPassword,
          commandTimeoutMs: config.redisCommandTimeoutMs,
          enabled: config.redisEnabled,
        })
      : undefined;
    if (redisClient) void redisClient.connect();
    const ingestionQueue = config.queueEnabled && config.redisQueueUrl
      ? new IngestionQueueProducer(config)
      : undefined;
    if (ingestionQueue) void ingestionQueue.connect();

    const server = createApp(config, { isShuttingDown: () => shuttingDown, redisClient, ingestionQueue }).listen(config.port, config.host, () => {
      console.log(`InfraMind listening on http://${config.host}:${config.port}`);
    });
    // Keep idle keep-alive above typical reverse-proxy timeouts while bounding slow header attacks
    // and keeping total request lifetime above queue (120 s) + inference (180 s) deadlines.
    server.headersTimeout = 30_000;
    server.keepAliveTimeout = 65_000;
    server.requestTimeout = 330_000;

    server.once('error', (error: NodeJS.ErrnoException) => {
      console.error('Failed to start listener:', error.code ?? 'UNKNOWN');
      process.exitCode = 1;
      void mongoose.disconnect();
    });

    const shutdown = (signalName: string) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logEvent('info', 'shutdown_started', { signal: signalName });
      // Stop accepting new connections and close idle keep-alive sockets immediately.
      // Give active SSE streams and writes a 5 s drain window before forcing socket closure.
      server.close(() => {
        clearTimeout(drainTimer);
        clearTimeout(hardTimer);
        void Promise.allSettled([redisClient?.quit(), ingestionQueue?.close(), mongoose.disconnect()]).finally(() => {
          logEvent('info', 'shutdown_complete', { signal: signalName });
        });
      });
      server.closeIdleConnections?.();
      const drainTimer = setTimeout(() => {
        logEvent('warn', 'shutdown_force_close_streams', { signal: signalName });
        server.closeAllConnections?.();
      }, 5000);
      drainTimer.unref();
      const hardTimer = setTimeout(() => process.exit(1), 8000);
      hardTimer.unref();
    };
    for (const signal of ['SIGINT', 'SIGTERM'] as const) {
      process.once(signal, () => shutdown(signal));
    }
  }
} catch (error) {
  if (!startupAbort.signal.aborted) {
    console.error('Startup failed. Check MongoDB and the server configuration.', error instanceof Error ? error.name : '');
    process.exitCode = 1;
  }
  await mongoose.disconnect();
}
