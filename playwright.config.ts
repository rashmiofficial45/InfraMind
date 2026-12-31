import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const executablePath = process.env.INFRAMIND_BROWSER_EXECUTABLE;
// Playwright starts a fresh profile per launch. Ardia shows native onboarding
// even in headless mode, so interactive reviews must use its running session.
if (executablePath && /^ardia(?:\.app)?$/i.test(basename(executablePath))) {
  throw new Error('Use "ardia browse tab new <local-url>" in the existing Ardia session. Unset INFRAMIND_BROWSER_EXECUTABLE for isolated Playwright tests.');
}

const mongo = process.env.INFRAMIND_TEST_MONGODB_URI;
if (!mongo) throw new Error('Set INFRAMIND_TEST_MONGODB_URI to a disposable local MongoDB server.');
const database = new URL(mongo);
if (!['localhost', '127.0.0.1'].includes(database.hostname)) throw new Error('Browser tests require loopback MongoDB.');
const ollama = process.env.INFRAMIND_BROWSER_OLLAMA_URL;
if (ollama && !['localhost', '127.0.0.1'].includes(new URL(ollama).hostname)) throw new Error('Browser tests require loopback Ollama.');
// Playwright reloads this config in each worker. Reuse the parent’s generated database name so
// browser setup, the app server and teardown target the same isolated data.
const workerDatabase = process.env.TEST_WORKER_INDEX !== undefined && process.env.INFRAMIND_BROWSER_TEST_URI;
const workerPath = workerDatabase ? new URL(workerDatabase).pathname : '';
database.pathname = /^\/inframind_browser_[a-f0-9]{32}$/.test(workerPath)
  ? workerPath : '/inframind_browser_' + randomUUID().replaceAll('-', '');
process.env.INFRAMIND_BROWSER_TEST_URI = database.toString();
const port = Number(process.env.INFRAMIND_BROWSER_PORT || 3032);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid browser test port.');
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  globalTeardown: './e2e/teardown.ts',
  workers: 1,
  outputDir: process.env.INFRAMIND_BROWSER_OUTPUT || 'test-results',
  projects: [{ name: 'mobile Chrome', use: { ...devices['Pixel 7'] } }],
  use: {
    baseURL,
    reducedMotion: 'reduce',
    launchOptions: { executablePath },
  },
  webServer: {
    command: 'node dist-server/server/index.js',
    url: baseURL + '/api/healthz',
    reuseExistingServer: false,
    env: {
      HOST: '127.0.0.1', PORT: String(port), PUBLIC_ORIGIN: '', MONGODB_URI: database.toString(),
      OLLAMA_URL: ollama || 'http://127.0.0.1:1',
      EMBED_MODEL: process.env.INFRAMIND_BROWSER_EMBED_MODEL || 'qwen3-embedding:0.6b',
      INFRAMIND_ADMIN_EMAIL: 'browser-test@example.test',
      INFRAMIND_ADMIN_PASSWORD: 'synthetic-browser-test-password',
    },
  },
});
