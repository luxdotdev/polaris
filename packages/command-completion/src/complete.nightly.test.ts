import { describe, expect, test } from "bun:test";
import { completeSync } from "./complete.ts";
import { preloadSpec } from "./registry.ts";

describe("lazy loading, ranking and sync latency", () => {
  test("sync spec-only matching for `git che` takes a median under 4 ms and stays within a 120 Hz frame", async () => {
    await preloadSpec("git");

    // Warm up JIT before timing.
    for (let i = 0; i < 10; i++) completeSync("git che", 7);

    const iterations = 100;
    const samples: Array<number> = [];

    for (let i = 0; i < iterations; i++) {
      const start = performance.now();
      const results = completeSync("git che", 7);
      const elapsed = performance.now() - start;

      expect(results[0]?.name).toBe("checkout");
      samples.push(elapsed);
    }

    samples.sort((a, b) => a - b);
    const median = samples[Math.floor(iterations / 2)] ?? 0;
    const p95 = samples[Math.floor(iterations * 0.95)] ?? 0;

    // ADR 0144: matching finishes within one frame of a keystroke; shared CI runners add tail jitter.
    expect(median).toBeLessThan(4);
    expect(p95).toBeLessThan(1000 / 120);
  });
});
