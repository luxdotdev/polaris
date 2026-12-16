import type { RequestTabLock } from "./relayTab.ts";

/** Shared by the tabs in one origin. A lock is held until its callback settles. */
export const tabLocks = (): RequestTabLock => {
  const held = new Set<string>();

  return async (name, options, hold) => {
    if (!options.ifAvailable) throw new Error("a second tab must not wait behind the first");

    if (held.has(name)) return hold(null);
    held.add(name);

    try {
      await hold({ name });
    } finally {
      held.delete(name);
    }
  };
};
