import { errorMessage } from '@spotted/core/lib/errors';
import type { Logger } from '@spotted/core/lib/logger';

export interface PollLoopOptions {
  intervalMs: number;
  /** Random extra delay (0..maxJitterMs) added to each interval. */
  maxJitterMs: number;
  run: () => Promise<void>;
  logger: Logger;
  random?: () => number;
}

export interface PollLoop {
  /** Stops scheduling and resolves once the in-flight cycle (if any) has finished. */
  stop(): Promise<void>;
}

/** Runs `run` now and then every interval (+ jitter). A tick that lands while a cycle is still running is skipped. */
export function startPollLoop(options: PollLoopOptions): PollLoop {
  const random = options.random ?? Math.random;
  let timer: NodeJS.Timeout | undefined;
  let current: Promise<void> | undefined;
  let stopped = false;

  const tick = () => {
    if (stopped) return;
    if (current) {
      options.logger.warn('previous cycle still running; skipping this tick');
    } else {
      current = options
        .run()
        .catch((err: unknown) => options.logger.error({ err: errorMessage(err) }, 'poll cycle crashed'))
        .finally(() => {
          current = undefined;
        });
    }
    timer = setTimeout(tick, options.intervalMs + Math.floor(random() * options.maxJitterMs));
  };

  tick();

  return {
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
