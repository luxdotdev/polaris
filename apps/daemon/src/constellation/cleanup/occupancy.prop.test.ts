import { expect, spyOn } from "bun:test";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { pathResolver } from "./occupancy.ts";

const PATHS = 3;

const step = gen.record({
  op: gen.constantFrom("read", "read", "last read", "appear"),
  path: gen.int(0, PATHS - 1),
});

const truth = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

propTest(
  "a last read sees every path that appeared, and no other read looks for a path twice (V-7)",
  { maxRuns: 60, timeout: 60_000 },
  property(gen.array(step, { minLength: 4, maxLength: 24 }), (steps) => {
    const dir = newTempDir("cleanup-paths-");
    const target = join(dir, "target");
    mkdirSync(target);
    const paths = Array.from({ length: PATHS }, (_, i) => join(dir, `path-${i}`));
    const appeared = new Set<string>();
    const looked = spyOn(realpathSync, "native");

    try {
      const { real, lookAgain } = pathResolver();
      let lastReads = 0;

      for (const { op, path } of steps) {
        const chosen = paths[path]!;

        if (op === "appear" && !appeared.has(chosen)) {
          symlinkSync(target, chosen, "junction");
          appeared.add(chosen);
        } else if (op === "read") real(chosen);
        else if (op === "last read") {
          lookAgain();
          lastReads++;
          expect(paths.map(real)).toEqual(paths.map(truth));
        }
      }

      for (const path of paths)
        expect(looked.mock.calls.filter(([p]) => p === path).length).toBeLessThanOrEqual(
          1 + lastReads
        );
    } finally {
      looked.mockRestore();
      removeTempDir(dir);
    }
  })
);
