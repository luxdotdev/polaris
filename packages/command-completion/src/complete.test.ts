import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { WITHFIG_COMMIT } from "../scripts/spec-list.ts";
import { complete, completeSync } from "./complete.ts";
import { scoreMatch } from "./rank.ts";
import { createSpecRegistry, hasSpec, listCommands, preloadSpec } from "./registry.ts";

describe("lazy loading, ranking and sync latency", () => {
  test("loads specs lazily one command at a time", async () => {
    const registry = createSpecRegistry();

    expect(registry.getCached("git")).toBeNull();
    expect(registry.getCached("npm")).toBeNull();
    expect(registry.getCached("docker")).toBeNull();

    // Sync fast path returns empty before the spec is loaded.
    expect(completeSync("git che", 7, { registry })).toEqual([]);

    const results = await complete("git che", 7, { cwd: "/repo", registry });

    expect(results.map((s) => s.name)).toContain("checkout");
    expect(registry.getCached("git")).not.toBeNull();
    expect(registry.getCached("npm")).toBeNull();
    expect(registry.getCached("docker")).toBeNull();

    // Subsequent sync calls hit the in-memory cache immediately.
    const syncResults = completeSync("git che", 7, { registry });

    expect(syncResults.map((s) => s.name)).toContain("checkout");
  });

  test("ranks exact > prefix > fuzzy matches and keeps hidden suggestions exact-only", async () => {
    const exact = scoreMatch("checkout", "checkout");
    const prefix = scoreMatch("checkout", "che");
    const fuzzy = scoreMatch("cherry-pick", "cp");

    expect(exact).not.toBeNull();
    expect(prefix).not.toBeNull();
    expect(fuzzy).not.toBeNull();
    expect(exact!.score).toBeGreaterThan(prefix!.score);
    expect(prefix!.score).toBeGreaterThan(fuzzy!.score);

    await preloadSpec("cd");

    const hiddenOmitted = completeSync("cd ", 3);

    expect(hiddenOmitted.map((s) => s.name)).not.toContain("-");

    const hiddenExact = completeSync("cd -", 4);

    expect(hiddenExact.map((s) => s.name)).toContain("-");
  });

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

  test("vendored specs carry MIT attribution headers, zero Node imports and load cleanly", async () => {
    const vendorDir = join(import.meta.dir, "..", "vendor");
    const specsDir = join(vendorDir, "specs");

    expect(existsSync(join(vendorDir, "LICENSE"))).toBe(true);
    expect(hasSpec("git")).toBe(true);
    expect(hasSpec("npm")).toBe(true);
    expect(hasSpec("docker")).toBe(true);
    expect(listCommands().length).toBeGreaterThanOrEqual(150);

    const expectedHeader = `// Portions adapted from withfig/autocomplete@${WITHFIG_COMMIT} (MIT)`;
    const files = readdirSync(specsDir).filter((name) => name.endsWith(".mjs"));

    expect(files.length).toBeGreaterThanOrEqual(150);

    for (const file of files) {
      const text = readFileSync(join(specsDir, file), "utf8");

      expect(text.startsWith(expectedHeader)).toBe(true);
      expect(text.includes("node:")).toBe(false);
    }

    const registry = createSpecRegistry();
    const loaded = await Promise.all(registry.list().map((command) => registry.load(command)));

    expect(loaded.every((spec) => spec !== null)).toBe(true);

    const figTypesHeader = readFileSync(join(import.meta.dir, "figTypes.ts"), "utf8").split(
      "\n"
    )[0];

    const figGenHeader = readFileSync(join(import.meta.dir, "figGenerators.ts"), "utf8").split(
      "\n"
    )[0];

    expect(figTypesHeader).toBe(
      "// Portions adapted from withfig/autocomplete-tools@18e5c67 (MIT)"
    );
    expect(figGenHeader).toBe("// Portions adapted from withfig/autocomplete-tools@52e96b6 (MIT)");
  });
});
