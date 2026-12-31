import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import mongoose from 'mongoose';
import { readConfig } from '../server/config.js';
import { IngestionWorkerRuntime } from '../server/ingestion-worker.js';
import { Document, Space, SpaceFile } from '../server/models.js';
import { Ollama } from '../server/ollama.js';
import { logEvent } from '../server/request-context.js';

const config = readConfig();
mongoose.set('bufferCommands', false);

async function connectMongo(uri: string, maxAttempts = 6) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
      return;
    } catch (err) {
      if (attempt === maxAttempts) throw err;
      await delay(Math.min(8000, 500 * 2 ** (attempt - 1)));
    }
  }
}

await connectMongo(config.uri);
await Promise.all([Document.init(), Space.init(), SpaceFile.init()]);

// Force all worker inference calls through the centralized gateway with zero direct Ollama access.
const ai = new Ollama({ ...config, serializeOllama: false });
const runtime = new IngestionWorkerRuntime(config, ai);
await runtime.start();

let draining = false;
const server = http.createServer(async (req, res) => {
  const path = new URL(req.url || '/', 'http://worker.local').pathname;
  if (req.method === 'GET' && path === '/healthz') {
    const ok = !draining && mongoose.connection.readyState === 1;
    res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ready: ok, draining, workerId: runtime.workerId }));
    return;
  }
  if (req.method === 'GET' && path === '/readyz') {
    const snap = await runtime.getSnapshot();
    const ok = !draining && mongoose.connection.readyState === 1 && snap.redisQueue.ready;
    res.writeHead(ok ? 200 : 503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ready: ok, database: mongoose.connection.readyState === 1, redisQueue: snap.redisQueue.ready }));
    return;
  }
  if (req.method === 'GET' && path === '/metrics') {
    const snap = await runtime.getSnapshot();
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(snap));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

server.listen(config.workerPort, '0.0.0.0', () => {
  logEvent('info', 'worker_metrics_listening', { port: config.workerPort, workerId: runtime.workerId });
});

async function stop(signal: string) {
  if (draining) return;
  draining = true;
  logEvent('info', 'worker_shutdown_signal', { signal, workerId: runtime.workerId });
  await runtime.shutdown();
  server.closeAllConnections?.();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await mongoose.disconnect().catch(() => undefined);
  process.exit(0);
}

process.on('SIGTERM', () => void stop('SIGTERM'));
process.on('SIGINT', () => void stop('SIGINT'));
