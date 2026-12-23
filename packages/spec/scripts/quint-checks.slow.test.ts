import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeChecks, selectShard, type QuintCheck } from "./quint-checks.ts";

const entries = ["A", "B", "C", "D", "E"];

test("odd-sized shards run every entry once and reject an invalid shard", () => {
  const first = selectShard(entries, "1/2");
  const second = selectShard(entries, "2/2");
  expect(first.length).toBe(3);
  expect([...first, ...second].sort()).toEqual(entries);
  expect(() => selectShard(entries, "3/2")).toThrow("--shard");
  expect(() => selectShard(entries, "1/6")).toThrow("--shard");
});

test("mutants need a violation and required witnesses need a nonzero count", async () => {
  const root = await mkdtemp(join(tmpdir(), "quint-checks-"));

  try {
    const path = join(root, "probe.qnt");
    await writeFile(
      path,
      `module probe {
      var x: int
      action init = x' = 0
      action step = x' = 1
      val safe = x == 0
      val unseen = x == 2
    }`
    );

    const run = (invariant: string, extra: ReadonlyArray<string> = []): QuintCheck => ({
      label: invariant,
      argv: [
        "run",
        path,
        `--invariant=${invariant}`,
        "--max-samples=1",
        "--seed=0x5eed",
        "--verbosity=1",
        ...extra,
      ],
      expectViolation: extra.length === 0,
    });

    expect(await executeChecks([run("safe")])).toBe(true);
    expect(await executeChecks([run("safe"), run("unknownInvariant")])).toBe(false);
    expect(await executeChecks([run("true", ["--witnesses", "unseen"])])).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
