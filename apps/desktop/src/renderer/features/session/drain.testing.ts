/** Taken before a test can fake the timers. */
const nextTask = setImmediate;

/**
 * Resolves once every promise already in motion has run, however long its chain: the microtask
 * queue empties before the next task. The fake bridge answers in microtasks, so it needs no sleep.
 */
export const drained = () => new Promise<void>((resolve) => void nextTask(resolve));
