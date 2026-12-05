import { expect, test } from "bun:test";
import { residentBytes } from "./memory.ts";

// The extractor refuses a child it can't weigh, so every supported Host must read this.
test("this process's resident memory reads as at least a Bun runtime's", () => {
  expect(residentBytes(process.pid)).toBeGreaterThan(16 * 1024 * 1024);
});
