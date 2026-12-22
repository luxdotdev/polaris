import { afterAll, beforeAll } from "bun:test";

/** happy-dom has no idle callback: for this file only, one that never runs its work. */
export const withoutIdleWork = () => {
  const own = Object.getOwnPropertyDescriptor(globalThis, "requestIdleCallback");

  beforeAll(() => {
    Object.defineProperty(globalThis, "requestIdleCallback", {
      configurable: true,
      writable: true,
      value: () => 0,
    });
  });

  afterAll(() => {
    if (own === undefined) Reflect.deleteProperty(globalThis, "requestIdleCallback");
    else Object.defineProperty(globalThis, "requestIdleCallback", own);
  });
};
