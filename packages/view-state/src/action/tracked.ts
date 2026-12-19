/**
 * Every store's `clear`, kept only once a test preload calls `trackStores`: the app never pays
 * for it, and a store made per mount is not held. Reached through `@polaris/view-state/testing`.
 */
let tracked: Set<() => void> | null = null;

/** Called by each store as it is made. */
export const track = (clear: () => void) => {
  tracked?.add(clear);
};

/** Keeps each store made from now on, for `clearStores`. Call it before the stores' modules load. */
export const trackStores = () => {
  tracked ??= new Set();
};

/** Clears every store made since `trackStores`: one teardown, so no test leaks into the next. */
export const clearStores = () => {
  for (const clear of tracked ?? []) clear();
};
