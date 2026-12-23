/** What only a real Hermes can answer; the compile check stays in `hermes.slow.test.ts`. */
import { describe, expect, test } from "bun:test";
import { runOnHermes } from "../../scripts/hermes.ts";
import { hermesVersion, hermesVmPath } from "../../scripts/hermesPaths.ts";
import listed from "./hermesMissing.json" with { type: "json" };

const vmBuilt = await Bun.file(hermesVmPath(hermesVersion())).exists();

const run = vmBuilt ? runOnHermes() : null;

const failures = (results: ReadonlyArray<{ ok: boolean; name: string; detail: string }>) =>
  results.flatMap((result) => (result.ok ? [] : [`${result.name}: ${result.detail}`]));

describe("the shared runtime on Hermes", () => {
  // The VM comes from `bun run hermes:build`; without it both are skipped.
  test.skipIf(!vmBuilt)(
    "every self-check passes on the hermes VM",
    async () => {
      const { results, vmOutput } = await run!;

      expect(results?.length, vmOutput).toBe(8);
      expect(failures(results ?? [])).toEqual([]);
    },
    120_000
  );

  // The test preload strips this list from Bun; a stale list hides a missing builtin.
  test.skipIf(!vmBuilt)(
    "hermesMissing.json lists every builtin Bun has and the hermes VM lacks",
    async () => {
      const { missing } = await run!;

      expect(missing).toEqual(listed);
    },
    120_000
  );
});
