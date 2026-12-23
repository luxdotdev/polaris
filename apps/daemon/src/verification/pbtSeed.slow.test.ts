import { expect, test } from "bun:test";
import { resolve } from "node:path";

/** The lines `pbtSeed.testing.ts` prints, run with no seed in the environment but `env`'s. */
const draw = (env: Record<string, string>): Array<string> => {
  const { POLARIS_PBT_SEED: _polaris, PBT_SEED: _tear, ...base } = process.env;

  const child = Bun.spawnSync([process.execPath, "test", "./src/verification/pbtSeed.testing.ts"], {
    cwd: resolve(import.meta.dir, "../.."),
    env: { ...base, ...env },
  });

  expect(child.exitCode).toBe(0);

  return child.stdout
    .toString()
    .split("\n")
    .filter((line) => line.startsWith("DRAWN"));
};

test("two runs with no seed set draw the same cases, and POLARIS_PBT_SEED changes them", () => {
  const first = draw({});

  expect(first).toHaveLength(2);
  expect(draw({})).toEqual(first);

  const other = draw({ POLARIS_PBT_SEED: "7" });

  expect(other.map((line) => line.split(" ")[2])).toEqual(["seed=7", "seed=7"]);
  expect(other[0]?.split(" ")[3]).not.toBe(first[0]?.split(" ")[3]);
  expect(other[1]?.split(" ")[3]).not.toBe(first[1]?.split(" ")[3]);
}, 60_000);
