/** Runs `run` once after `delay` ms, and returns its cancel; tests pass their own. */
export type Schedule = (run: () => void, delay: number) => () => void;

/** A timer that never keeps the app alive. */
export const scheduleTimer: Schedule = (run, delay) => {
  const timer = setTimeout(run, delay);
  timer.unref();

  return () => clearTimeout(timer);
};
