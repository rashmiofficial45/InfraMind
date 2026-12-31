export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export class CircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private consecutiveFailures = 0;
  private openedAt = 0;
  private halfOpenInFlight = false;

  constructor(
    private readonly failureThreshold: number,
    private readonly resetTimeoutMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  currentState(): CircuitState {
    if (this.state === 'OPEN' && this.now() - this.openedAt >= this.resetTimeoutMs) {
      return 'HALF_OPEN';
    }
    return this.state;
  }

  retryAfterSeconds(): number {
    if (this.currentState() !== 'OPEN') return 1;
    const remainingMs = Math.max(0, this.resetTimeoutMs - (this.now() - this.openedAt));
    return Math.max(1, Math.ceil(remainingMs / 1000));
  }

  // Returns whether a request may proceed. In HALF_OPEN, only a single probe is allowed.
  allow(): { allowed: boolean; isProbe: boolean; state: CircuitState } {
    const state = this.currentState();
    if (state === 'CLOSED') return { allowed: true, isProbe: false, state };
    if (state === 'OPEN') return { allowed: false, isProbe: false, state };
    // Transition lazily into HALF_OPEN and admit exactly one probe.
    this.state = 'HALF_OPEN';
    if (this.halfOpenInFlight) {
      return { allowed: false, isProbe: false, state: 'HALF_OPEN' };
    }
    this.halfOpenInFlight = true;
    return { allowed: true, isProbe: true, state: 'HALF_OPEN' };
  }

  recordSuccess(isProbe = false) {
    if (isProbe || this.state !== 'CLOSED') {
      this.halfOpenInFlight = false;
    }
    this.state = 'CLOSED';
    this.consecutiveFailures = 0;
    this.openedAt = 0;
  }

  recordFailure(isProbe = false) {
    if (isProbe || this.state === 'HALF_OPEN') {
      this.halfOpenInFlight = false;
      this.state = 'OPEN';
      this.openedAt = this.now();
      return;
    }
    this.consecutiveFailures++;
    if (this.consecutiveFailures >= this.failureThreshold) {
      this.state = 'OPEN';
      this.openedAt = this.now();
    }
  }

  // Force the breaker OPEN when upstream fails to release safely after cancellation/timeout.
  forceOpen() {
    this.halfOpenInFlight = false;
    this.state = 'OPEN';
    this.openedAt = this.now();
  }

  // If a HALF_OPEN probe was cancelled by the client (not an upstream fault), release the probe slot.
  releaseProbe(isProbe: boolean) {
    if (isProbe && this.state === 'HALF_OPEN') {
      this.halfOpenInFlight = false;
    }
  }

  snapshot() {
    return {
      state: this.currentState(),
      consecutiveFailures: this.consecutiveFailures,
      retryAfterSeconds: this.currentState() === 'OPEN' ? this.retryAfterSeconds() : 0,
    };
  }
}
