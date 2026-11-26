import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@spotted/core/lib/logger';
import { startPollLoop } from '../src/core/schedule.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('startPollLoop', () => {
  it('runs immediately, then every interval plus jitter', async () => {
    const run = vi.fn(async () => {});
    const loop = startPollLoop({ intervalMs: 1000, maxJitterMs: 500, random: () => 0.5, run, logger });

    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1249);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(2);
    await loop.stop();
  });

  it('skips ticks while a cycle is still running', async () => {
    const slow = deferred();
    const run = vi.fn(() => slow.promise);
    const loop = startPollLoop({ intervalMs: 1000, maxJitterMs: 0, run, logger });

    await vi.advanceTimersByTimeAsync(3000); // three ticks land during the slow cycle
    expect(run).toHaveBeenCalledTimes(1);

    slow.resolve();
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    await loop.stop();
  });

  it('stop() waits for the in-flight cycle and schedules nothing after', async () => {
    const slow = deferred();
    const run = vi.fn(() => slow.promise);
    const loop = startPollLoop({ intervalMs: 1000, maxJitterMs: 0, run, logger });

    let stopped = false;
    const stopping = loop.stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toBe(false);

    slow.resolve();
    await stopping;
    await vi.advanceTimersByTimeAsync(5000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('survives a crashing cycle', async () => {
    const run = vi.fn(async () => {
      throw new Error('db locked');
    });
    const loop = startPollLoop({ intervalMs: 1000, maxJitterMs: 0, run, logger });
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    await loop.stop();
  });
});
