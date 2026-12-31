import type { Account, Health } from '../../shared/contracts';

export function sameHealth(a: Health | null, b: Health | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.database === b.database &&
    a.ollama === b.ollama &&
    a.chatReady === b.chatReady &&
    a.embeddingReady === b.embeddingReady &&
    a.busy === b.busy &&
    a.model === b.model &&
    a.embedding === b.embedding &&
    a.searchProvider === b.searchProvider
  );
}

export function sameAccount(a: Account | null | undefined, b: Account | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a._id === b._id && a.email === b.email && a.role === b.role && a.disabled === b.disabled;
}

export interface HealthPollOptions {
  run: (signal: AbortSignal) => Promise<void>;
  onError?: (error: unknown) => boolean; // return true to stop polling (e.g. 401)
  intervalMs?: number;
  hiddenIntervalMs?: number;
  maxBackoffMs?: number;
  immediate?: boolean;
}

// Non-overlapping poll loop with exponential backoff on failures and reduced frequency when hidden.
export function startHealthPoll({
  run,
  onError,
  intervalMs = 10_000,
  hiddenIntervalMs = 60_000,
  maxBackoffMs = 60_000,
  immediate = true,
}: HealthPollOptions): () => void {
  let stopped = false;
  let inFlight = false;
  let failures = 0;
  let timer: number | undefined;
  const controller = new AbortController();

  function clearTimer() {
    if (timer !== undefined) {
      window.clearTimeout(timer);
      timer = undefined;
    }
  }

  function nextDelay() {
    const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (failures > 0) {
      const backoff = Math.min(maxBackoffMs, intervalMs * 2 ** (failures - 1));
      return hidden ? Math.max(hiddenIntervalMs, backoff) : backoff;
    }
    return hidden ? hiddenIntervalMs : intervalMs;
  }

  function schedule(delay = nextDelay()) {
    clearTimer();
    if (stopped) return;
    timer = window.setTimeout(() => { void tick(); }, delay);
  }

  async function tick() {
    if (stopped || inFlight) return;
    clearTimer();
    inFlight = true;
    try {
      await run(controller.signal);
      if (stopped || controller.signal.aborted) return;
      failures = 0;
      schedule();
    } catch (error) {
      if (stopped || controller.signal.aborted) return;
      failures++;
      if (onError?.(error)) {
        stopped = true;
        return;
      }
      schedule();
    } finally {
      inFlight = false;
    }
  }

  const onVisibility = () => {
    if (stopped || inFlight) return;
    if (document.visibilityState === 'visible') void tick();
    else schedule();
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }

  if (immediate) void tick();
  else schedule();

  return () => {
    stopped = true;
    clearTimer();
    controller.abort();
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility);
    }
  };
}
