// Coalesces rapid SSE token bursts into one paint per animation frame while falling back to a
// timer in background tabs where requestAnimationFrame is suspended.

export interface TextStreamStore {
  read: () => string;
  subscribe: (listener: () => void) => () => void;
  push: (delta: string) => void;
  replace: (next: string) => void;
  flush: () => void;
  clear: () => void;
  dispose: () => void;
}

export interface StreamScheduler {
  isHidden?: () => boolean;
  raf?: (cb: () => void) => number;
  cancelRaf?: (id: number) => void;
  setTimer?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
  hiddenDelayMs?: number;
}

export function createTextStream(initial = '', scheduler: StreamScheduler = {}): TextStreamStore {
  const isHidden = scheduler.isHidden ?? (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  const raf = scheduler.raf ?? (cb => requestAnimationFrame(cb));
  const cancelRaf = scheduler.cancelRaf ?? (id => cancelAnimationFrame(id));
  const setTimer = scheduler.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = scheduler.clearTimer ?? (id => clearTimeout(id));
  const hiddenDelayMs = scheduler.hiddenDelayMs ?? 80;

  let committed = initial;
  let buffered = initial;
  let rafId: number | undefined;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const listeners = new Set<() => void>();

  function cancelScheduled() {
    if (rafId !== undefined) {
      cancelRaf(rafId);
      rafId = undefined;
    }
    if (timerId !== undefined) {
      clearTimer(timerId);
      timerId = undefined;
    }
  }

  function flush() {
    cancelScheduled();
    if (disposed || committed === buffered) return;
    committed = buffered;
    for (const listener of listeners) listener();
  }

  function schedule() {
    if (disposed) return;
    const hidden = isHidden();
    if (hidden ? timerId !== undefined : rafId !== undefined) return;
    // A frame queued before the tab was hidden may never run until it is visible again.
    cancelScheduled();
    if (hidden) {
      timerId = setTimer(() => {
        timerId = undefined;
        flush();
      }, hiddenDelayMs);
    } else {
      rafId = raf(() => {
        rafId = undefined;
        flush();
      });
    }
  }

  return {
    read: () => committed,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    push(delta) {
      if (disposed || !delta) return;
      buffered += delta;
      schedule();
    },
    replace(next) {
      if (disposed) return;
      buffered = next;
      flush();
    },
    flush,
    clear() {
      if (disposed) return;
      cancelScheduled();
      buffered = '';
      if (committed !== '') {
        committed = '';
        for (const listener of listeners) listener();
      }
    },
    dispose() {
      disposed = true;
      cancelScheduled();
      listeners.clear();
    },
  };
}
