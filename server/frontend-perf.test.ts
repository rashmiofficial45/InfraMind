import assert from 'node:assert/strict';
import test from 'node:test';
import { createTextStream } from '../client/src/stream-buffer.js';
import { sameAccount, sameHealth, startHealthPoll } from '../client/src/health-poll.js';

function fakeScheduler(hidden = false) {
  let nextRaf = 1;
  let nextTimer = 1;
  const rafs = new Map<number, () => void>();
  const timers = new Map<number, () => void>();
  let isHidden = hidden;
  return {
    scheduler: {
      isHidden: () => isHidden,
      raf: (cb: () => void) => { const id = nextRaf++; rafs.set(id, cb); return id; },
      cancelRaf: (id: number) => { rafs.delete(id); },
      setTimer: (cb: () => void) => { const id = nextTimer++; timers.set(id, cb); return id as unknown as ReturnType<typeof setTimeout>; },
      clearTimer: (id: ReturnType<typeof setTimeout>) => { timers.delete(id as unknown as number); },
      hiddenDelayMs: 50,
    },
    setHidden(value: boolean) { isHidden = value; },
    rafCount: () => rafs.size,
    timerCount: () => timers.size,
    runRaf() {
      const pending = [...rafs.values()];
      rafs.clear();
      for (const cb of pending) cb();
    },
    runTimers() {
      const pending = [...timers.values()];
      timers.clear();
      for (const cb of pending) cb();
    },
  };
}

test('createTextStream coalesces rapid token bursts into one paint and preserves order and Unicode', () => {
  const fake = fakeScheduler(false);
  const stream = createTextStream('', fake.scheduler);
  const snapshots: string[] = [];
  stream.subscribe(() => snapshots.push(stream.read()));

  stream.push('Hel');
  stream.push('lo ');
  stream.push('café ');
  stream.push('🚀');
  assert.equal(fake.rafCount(), 1, 'burst must schedule only one RAF');
  assert.equal(stream.read(), '');

  fake.runRaf();
  assert.deepEqual(snapshots, ['Hello café 🚀']);

  // Flush delivers remaining buffered content synchronously on done/error/cancel.
  stream.push(' done!');
  stream.flush();
  assert.deepEqual(snapshots, ['Hello café 🚀', 'Hello café 🚀 done!']);
  assert.equal(fake.rafCount(), 0);
});

test('createTextStream falls back to timers when tab is hidden and stops updates after dispose', () => {
  const fake = fakeScheduler(true);
  const stream = createTextStream('', fake.scheduler);
  const seen: string[] = [];
  stream.subscribe(() => seen.push(stream.read()));

  stream.push('background ');
  stream.push('token');
  assert.equal(fake.rafCount(), 0);
  assert.equal(fake.timerCount(), 1);
  fake.runTimers();
  assert.deepEqual(seen, ['background token']);

  stream.push('ignored-after-dispose');
  stream.dispose();
  assert.equal(fake.timerCount(), 0);
  fake.runTimers();
  assert.deepEqual(seen, ['background token']);
});

test('sameHealth and sameAccount detect semantic equality to suppress unchanged poll rerenders', () => {
  const h1 = { database: true, ollama: true, chatReady: true, embeddingReady: true, busy: false, model: 'q', embedding: 'e', searchProvider: 'Wikipedia' };
  const h2 = { ...h1 };
  const h3 = { ...h1, busy: true };
  assert.equal(sameHealth(h1, h2), true);
  assert.equal(sameHealth(h1, h3), false);
  assert.equal(sameHealth(null, null), true);
  assert.equal(sameHealth(h1, null), false);

  const a1 = { _id: '1', email: 'a@b.test', role: 'admin' as const };
  assert.equal(sameAccount(a1, { ...a1 }), true);
  assert.equal(sameAccount(a1, { ...a1, role: 'operator' }), false);
});

test('a pending stream follows visibility changes without duplicate deliveries', () => {
  const fake = fakeScheduler();
  const stream = createTextStream('', fake.scheduler);
  const seen: string[] = [];
  stream.subscribe(() => seen.push(stream.read()));
  stream.push('one');
  fake.setHidden(true);
  stream.push(' two');
  assert.equal(fake.rafCount(), 0);
  fake.runTimers();
  stream.push(' three');
  fake.setHidden(false);
  stream.push(' four');
  assert.equal(fake.timerCount(), 0);
  fake.runRaf();
  assert.deepEqual(seen, ['one two', 'one two three four']);
});

test('polling waits for the response, backs off, slows when hidden and aborts on cleanup', async t => {
  const tab = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const timers = new Map<number, { run: () => void; delay: number }>();
  let id = 0;
  const clock = {
    setTimeout(run: () => void, delay: number) { timers.set(++id, { run, delay }); return id; },
    clearTimeout(key: number) { timers.delete(key); },
  };
  Object.assign(globalThis, { window: clock, document: tab });
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
  });
  const delay = () => {
    assert.equal(timers.size, 1);
    return timers.get(id)!.delay;
  };
  let calls = 0;
  let signal: AbortSignal | undefined;
  const stop = startHealthPoll({
    run: async current => {
      signal = current;
      if (++calls <= 2) throw new Error('offline');
    },
  });
  tab.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls, 1);
  await Promise.resolve();
  assert.equal(delay(), 10000);
  timers.get(id)!.run();
  await Promise.resolve();
  assert.equal(delay(), 20000);
  tab.visibilityState = 'hidden';
  tab.dispatchEvent(new Event('visibilitychange'));
  assert.equal(delay(), 60000);
  tab.visibilityState = 'visible';
  tab.dispatchEvent(new Event('visibilitychange'));
  await Promise.resolve();
  assert.equal(calls, 3);
  assert.equal(delay(), 10000);
  stop();
  tab.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls, 3);
  assert.equal(timers.size, 0);
  assert.equal(signal?.aborted, true);
});
