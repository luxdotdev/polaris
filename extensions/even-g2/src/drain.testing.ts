/**
 * Resolves once every promise already in motion has run, however long its chain. The fakes answer
 * in microtasks, so what a test set off is over; drawing has a timer, so wait for `app.settled()`.
 */
export const drained = () => new Promise<void>((resolve) => void setImmediate(resolve));
