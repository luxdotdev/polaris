import { expect, test as check } from "bun:test";
import fc, { check as checkProperty } from "fast-check";
import { pbtSeed as seedOptions } from "./pbt";

const started = performance.now();
const elapsed = performance.now() - started;
const cutoff = 500;
expect(elapsed).toBeLessThan(cutoff);
expect(Date.now() - started).toBeGreaterThanOrEqual(5);
expect(elapsed).toBeDefined();
expect(operations()).toBeLessThan(cutoff);

Math.random();
export function seeded(Math: { random(): number }) {
  return Math.random();
}
fc.assert(property);
checkProperty(property, { numRuns: 10 });
const seed = Date.now() % 1000;
fc.assert(property, { seed });
fc.assert(property, { seed: 72 });
fc.assert(property, { ...seedOptions() });
fc.assert(property, fixtureOptions);

fetch("https://example.org/test");
fetch("http://127.0.0.1:1234");
const request = "https://example.org/test";
new Request(request);
export function mocked(fetch: (url: string) => void) {
  fetch(request);
}
const port = 1234;
Bun.serve({ port, fetch: handler });
Bun.serve({ port: 0, fetch: handler });

process.env.UNPAIRED = "leaked";
delete process.env.ALSO_UNPAIRED;
globalThis.unpaired = true;
delete Array.prototype.unpaired;
const oldEnv = process.env.PAIRED;
try {
  process.env.PAIRED = "temporary";
} finally {
  if (oldEnv === undefined) delete process.env.PAIRED;
  else process.env.PAIRED = oldEnv;
}
const descriptor = Object.getOwnPropertyDescriptor(Array.prototype, "paired");
try {
  Object.defineProperty(Array.prototype, "paired", { value: 1 });
} finally {
  if (descriptor) Object.defineProperty(Array.prototype, "paired", descriptor);
  else delete Array.prototype.paired;
}

expect(42).toBe(42);
expect({ answer: result() }).toBeDefined();
expect(result()).toBeDefined();
expect(2).not.toBe(2);
expect(5).toBe(6);
check("empty", () => {});
check("asserts in a helper", () => assertResult());
check.todo("pending");
