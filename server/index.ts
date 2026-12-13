import mongoose from 'mongoose';
import { createApp } from './app.js';
import { bootstrapAdmin } from './auth.js';
import { readConfig } from './config.js';
import { reconcileDocuments } from './knowledge.js';
import { Document, Session, Space, SpaceFile, User } from './models.js';

const config = readConfig();
mongoose.set('bufferCommands', false);
try {
  await mongoose.connect(config.uri, { serverSelectionTimeoutMS: 8000 });
  await Promise.all([User.init(), Session.init(), Document.init(), Space.init(), SpaceFile.init()]);
  await bootstrapAdmin();
  await reconcileDocuments();
  const server = createApp(config).listen(config.port, config.host, () => {
    console.log(`InfraMind listening on http://${config.host}:${config.port}`);
  });
  server.once('error', error => {
    console.error('Failed to start listener:', error.message);
    process.exitCode = 1;
    void mongoose.disconnect();
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => {
      server.close(() => { void mongoose.disconnect(); });
      setTimeout(() => process.exit(1), 8000).unref();
    });
  }
} catch (error) {
  console.error('Startup failed. Check MongoDB and the server configuration.', error instanceof Error ? error.name : '');
  await mongoose.disconnect();
  process.exitCode = 1;
}
