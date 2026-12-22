import { jest } from "bun:test";

/**
 * Back to real timers, once what waits on the fake ones has run. React's scheduler keeps one task
 * in flight: dropped with the fake timers, no later render in the process would be scheduled.
 */
export const backToRealTimers = () => {
  if (!jest.isFakeTimers()) return;

  jest.runOnlyPendingTimers();
  jest.useRealTimers();
};
