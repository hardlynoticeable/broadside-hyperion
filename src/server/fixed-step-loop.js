/**
 * BROADSIDE HYPERION — Fixed-Step Simulation Loop
 *
 * Advances the authoritative simulation on real elapsed time instead of counting
 * timer callbacks. On Windows, setInterval(fn, 1000 / 60) fires roughly every
 * 31 ms, which would run the game at ~55% speed if each callback stepped 1/60 s.
 * This loop instead runs as many fixed ticks as real time owes (capped), so the
 * simulation runs at 60 ticks per real second regardless of timer resolution.
 */

/**
 * Creates a real-time fixed-step loop.
 *
 * Each pump() runs every tick that is due by `now()`, up to `maxCatchUpTicks`.
 * If the loop is further behind than one step after that, the backlog is dropped
 * (nextTickAt is reset to now + stepMs) so a long stall never produces a burst
 * of catch-up ticks. onAfterTicks runs at most once per pump, after all of that
 * pump's ticks, which is where snapshot broadcasts belong.
 *
 * @param {object} [options]
 * @param {number} [options.stepMs=1000/60] Simulation step length in milliseconds.
 * @param {number} [options.maxCatchUpTicks=5] Maximum ticks run in a single pump.
 * @param {() => number} [options.now] Monotonic clock in milliseconds.
 * @param {() => void} [options.onTick] Called once per simulation tick.
 * @param {(ticksRun: number) => void} [options.onAfterTicks] Called once per pump that ran at least one tick.
 * @param {(fn: () => void, ms: number) => any} [options.schedule] Schedules the next pump.
 * @param {(handle: any) => void} [options.cancel] Cancels a scheduled pump.
 * @returns {{ start: () => void, stop: () => void, pump: () => number, readonly running: boolean }}
 *   start() begins scheduled pumps (idempotent), stop() cancels them (idempotent),
 *   pump() runs due ticks now and returns how many ran.
 */
export function createFixedStepLoop({
  stepMs = 1000 / 60,
  maxCatchUpTicks = 5,
  now = () => performance.now(),
  onTick = () => {},
  onAfterTicks,
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = clearTimeout,
} = {}) {
  let running = false;
  let nextTickAt = null;
  let timer = null;

  const pump = () => {
    const t = now();
    if (nextTickAt === null) {
      nextTickAt = t + stepMs;
    }

    let ticksRun = 0;
    while (t >= nextTickAt && ticksRun < maxCatchUpTicks) {
      // Advance before calling onTick so a throwing tick does not repeat forever.
      nextTickAt += stepMs;
      ticksRun++;
      onTick();
    }

    // Drop any backlog left after a stall instead of bursting to catch up.
    if (t - nextTickAt >= stepMs) {
      nextTickAt = t + stepMs;
    }

    if (ticksRun > 0) {
      onAfterTicks?.(ticksRun);
    }
    return ticksRun;
  };

  const scheduleNext = () => {
    const delay = Math.max(0, nextTickAt - now());
    timer = schedule(scheduledPump, delay);
  };

  const scheduledPump = () => {
    timer = null;
    if (!running) return;
    try {
      pump();
    } catch (err) {
      console.error('[fixed-step-loop] tick failed:', err);
    }
    if (running) {
      scheduleNext();
    }
  };

  return {
    start() {
      if (running) return;
      running = true;
      nextTickAt = now() + stepMs;
      scheduleNext();
    },
    stop() {
      if (!running) return;
      running = false;
      if (timer !== null) {
        cancel(timer);
        timer = null;
      }
    },
    pump,
    get running() {
      return running;
    },
  };
}
