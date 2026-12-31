function boundedInt(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`Invalid ${name}: expected integer in [${min}, ${max}].`);
  }
  return n;
}

export interface GatewayConfig {
  host: string;
  port: number;
  upstreamUrl: string;
  authToken?: string;
  maxConcurrency: number;
  interactiveQueueLimit: number;
  backgroundQueueLimit: number;
  fairnessSkips: number;
  queueTimeoutMs: number;
  upstreamTimeoutMs: number;
  embedTimeoutMs: number;
  cancelGraceMs: number;
  cancelCooldownMs: number;
  lingeringHardCapMs: number;
  startupCooldownMs: number;
  drainTimeoutMs: number;
  circuitFailureThreshold: number;
  circuitResetTimeoutMs: number;
  maxBodyBytes: number;
  probeTimeoutMs: number;
}

export function readGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
  const upstreamUrl = (env.GATEWAY_UPSTREAM_URL || env.OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const parsed = new URL(upstreamUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('GATEWAY_UPSTREAM_URL must use http or https.');
  }
  return {
    host: env.GATEWAY_HOST || '0.0.0.0',
    port: boundedInt(env.GATEWAY_PORT, 11435, 1, 65535, 'GATEWAY_PORT'),
    upstreamUrl,
    authToken: env.GATEWAY_AUTH_TOKEN?.trim() || undefined,
    maxConcurrency: boundedInt(env.GATEWAY_MAX_CONCURRENCY, 1, 1, 8, 'GATEWAY_MAX_CONCURRENCY'),
    interactiveQueueLimit: boundedInt(env.GATEWAY_INTERACTIVE_QUEUE_LIMIT, 4, 0, 64, 'GATEWAY_INTERACTIVE_QUEUE_LIMIT'),
    backgroundQueueLimit: boundedInt(env.GATEWAY_BACKGROUND_QUEUE_LIMIT, 8, 0, 128, 'GATEWAY_BACKGROUND_QUEUE_LIMIT'),
    fairnessSkips: boundedInt(env.GATEWAY_FAIRNESS_SKIPS, 2, 1, 16, 'GATEWAY_FAIRNESS_SKIPS'),
    queueTimeoutMs: boundedInt(env.GATEWAY_QUEUE_TIMEOUT_MS, 120_000, 100, 600_000, 'GATEWAY_QUEUE_TIMEOUT_MS'),
    upstreamTimeoutMs: boundedInt(env.GATEWAY_UPSTREAM_TIMEOUT_MS, 180_000, 100, 600_000, 'GATEWAY_UPSTREAM_TIMEOUT_MS'),
    embedTimeoutMs: boundedInt(env.GATEWAY_EMBED_TIMEOUT_MS, 60_000, 100, 600_000, 'GATEWAY_EMBED_TIMEOUT_MS'),
    cancelGraceMs: boundedInt(env.GATEWAY_CANCEL_GRACE_MS, 5_000, 50, 60_000, 'GATEWAY_CANCEL_GRACE_MS'),
    cancelCooldownMs: boundedInt(env.GATEWAY_CANCEL_COOLDOWN_MS, 0, 0, 60_000, 'GATEWAY_CANCEL_COOLDOWN_MS'),
    lingeringHardCapMs: boundedInt(env.GATEWAY_LINGERING_HARD_CAP_MS, 30_000, 50, 300_000, 'GATEWAY_LINGERING_HARD_CAP_MS'),
    startupCooldownMs: boundedInt(env.GATEWAY_STARTUP_COOLDOWN_MS, 0, 0, 30_000, 'GATEWAY_STARTUP_COOLDOWN_MS'),
    drainTimeoutMs: boundedInt(env.GATEWAY_DRAIN_TIMEOUT_MS, 20_000, 100, 120_000, 'GATEWAY_DRAIN_TIMEOUT_MS'),
    circuitFailureThreshold: boundedInt(env.GATEWAY_CIRCUIT_FAILURE_THRESHOLD, 3, 1, 20, 'GATEWAY_CIRCUIT_FAILURE_THRESHOLD'),
    circuitResetTimeoutMs: boundedInt(env.GATEWAY_CIRCUIT_RESET_TIMEOUT_MS, 15_000, 100, 300_000, 'GATEWAY_CIRCUIT_RESET_TIMEOUT_MS'),
    maxBodyBytes: boundedInt(env.GATEWAY_MAX_BODY_BYTES, 4 * 1024 * 1024, 1024, 32 * 1024 * 1024, 'GATEWAY_MAX_BODY_BYTES'),
    probeTimeoutMs: boundedInt(env.GATEWAY_PROBE_TIMEOUT_MS, 2_500, 100, 15_000, 'GATEWAY_PROBE_TIMEOUT_MS'),
  };
}
