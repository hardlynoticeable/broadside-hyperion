import { describe, it, expect, vi, afterEach } from 'vitest';
import { createFixedStepLoop } from '../../src/server/fixed-step-loop.js';

const STEP_MS = 1000 / 60;

/**
 * Fake clock with a manual scheduler. The scheduler captures one pending pump;
 * fire() runs it, which models a timer callback arriving at the current fake time.
 */
function makeClock() {
  const clock = {
    t: 0,
    pending: null,
    scheduleCalls: 0,
    now: () => clock.t,
    schedule: (fn, ms) => {
      clock.scheduleCalls++;
      const id = { fn, ms };
      clock.pending = id;
      return id;
    },
    cancel: (id) => {
      if (clock.pending === id) clock.pending = null;
    },
    fire() {
      const p = clock.pending;
      if (!p) return false;
      clock.pending = null;
      p.fn();
      return true;
    },
  };
  return clock;
}

/**
 * Builds a loop that mirrors the app.js wiring: ticks every step, snapshot
 * broadcast flagged on even ticks and sent once per pump.
 */
function makeAppLikeLoop(clock, extra = {}) {
  const stats = { ticks: 0, broadcasts: 0, afterCalls: 0, maxAfterPerPump: 0 };
  let tickCounter = 0;
  let broadcastDue = false;
  const loop = createFixedStepLoop({
    stepMs: STEP_MS,
    now: clock.now,
    schedule: clock.schedule,
    cancel: clock.cancel,
    onTick() {
      stats.ticks++;
      tickCounter++;
      if (tickCounter % 2 === 0) broadcastDue = true;
      extra.onTick?.();
    },
    onAfterTicks() {
      stats.afterCalls++;
      if (broadcastDue) {
        broadcastDue = false;
        stats.broadcasts++;
      }
    },
  });
  return { loop, stats };
}

describe('createFixedStepLoop', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('runs about 60 ticks and 30 broadcasts per second with 31 ms timer pumps', () => {
    const clock = makeClock();
    const { loop, stats } = makeAppLikeLoop(clock);
    loop.start();

    let pumps = 0;
    while (clock.t < 1000) {
      clock.t += 31;
      clock.fire();
      pumps++;
    }

    expect(stats.ticks).toBeGreaterThanOrEqual(59);
    expect(stats.ticks).toBeLessThanOrEqual(61);
    expect(stats.broadcasts).toBeGreaterThanOrEqual(29);
    expect(stats.broadcasts).toBeLessThanOrEqual(31);
    expect(stats.afterCalls).toBeLessThanOrEqual(pumps);
    expect(stats.broadcasts).toBeLessThanOrEqual(stats.afterCalls);
    loop.stop();
  });

  it('runs about 60 ticks and 30 broadcasts per second with 16.67 ms pumps', () => {
    const clock = makeClock();
    const { loop, stats } = makeAppLikeLoop(clock);
    loop.start();

    for (let i = 1; i <= 60; i++) {
      clock.t = (i * 1000) / 60;
      clock.fire();
    }

    expect(stats.ticks).toBeGreaterThanOrEqual(59);
    expect(stats.ticks).toBeLessThanOrEqual(61);
    expect(stats.broadcasts).toBeGreaterThanOrEqual(29);
    expect(stats.broadcasts).toBeLessThanOrEqual(31);
    loop.stop();
  });

  it('never calls onAfterTicks more than once per pump', () => {
    const clock = makeClock();
    const afterSpy = vi.fn();
    const loop = createFixedStepLoop({
      stepMs: STEP_MS,
      now: clock.now,
      schedule: clock.schedule,
      cancel: clock.cancel,
      onAfterTicks: afterSpy,
    });
    loop.start();
    clock.t = 500;
    const ran = loop.pump();
    expect(ran).toBeGreaterThan(1);
    expect(afterSpy).toHaveBeenCalledTimes(1);
    expect(afterSpy).toHaveBeenCalledWith(ran);
    loop.stop();
  });

  it('caps a 2000 ms stall at maxCatchUpTicks and does not burst afterwards', () => {
    const clock = makeClock();
    const onTick = vi.fn();
    const loop = createFixedStepLoop({
      stepMs: STEP_MS,
      maxCatchUpTicks: 5,
      now: clock.now,
      schedule: clock.schedule,
      cancel: clock.cancel,
      onTick,
    });
    loop.start();

    clock.t = 2000;
    expect(loop.pump()).toBe(5);
    expect(onTick).toHaveBeenCalledTimes(5);

    let total = 0;
    for (let i = 1; i <= 10; i++) {
      clock.t = 2000 + i * 31;
      const ran = loop.pump();
      expect(ran).toBeGreaterThanOrEqual(1);
      expect(ran).toBeLessThanOrEqual(2);
      total += ran;
    }
    expect(total).toBeGreaterThanOrEqual(15);
    expect(total).toBeLessThanOrEqual(21);
    loop.stop();
  });

  it('stop() prevents further scheduled pumps', () => {
    const clock = makeClock();
    const { loop, stats } = makeAppLikeLoop(clock);
    loop.start();
    clock.t = 31;
    clock.fire();
    const ticksBefore = stats.ticks;
    expect(ticksBefore).toBeGreaterThan(0);

    loop.stop();
    expect(loop.running).toBe(false);
    expect(clock.pending).toBeNull();

    clock.t = 500;
    expect(clock.fire()).toBe(false);
    expect(stats.ticks).toBe(ticksBefore);
  });

  it('start() twice does not double-schedule', () => {
    const clock = makeClock();
    const { loop } = makeAppLikeLoop(clock);
    loop.start();
    loop.start();
    expect(clock.scheduleCalls).toBe(1);
    expect(loop.running).toBe(true);
    loop.stop();
    loop.stop();
    expect(loop.running).toBe(false);
  });

  it('keeps pumping after onTick throws once and logs the error', () => {
    const clock = makeClock();
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    const loop = createFixedStepLoop({
      stepMs: STEP_MS,
      now: clock.now,
      schedule: clock.schedule,
      cancel: clock.cancel,
      onTick() {
        calls++;
        if (calls === 1) throw new Error('boom');
      },
    });
    loop.start();

    for (let i = 1; i <= 30; i++) {
      clock.t = i * 31;
      clock.fire();
    }

    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(calls).toBeGreaterThan(20);
    expect(loop.running).toBe(true);
    expect(clock.pending).not.toBeNull();
    loop.stop();
  });
});
