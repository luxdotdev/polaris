import { describe, expect, test } from "bun:test";
import { runOnHermes } from "../../scripts/hermes.ts";
import { runSelfCheck } from "./selfCheck.ts";

const run = runOnHermes();

const failures = (results: ReadonlyArray<{ ok: boolean; name: string; detail: string }>) =>
  results.flatMap((result) => (result.ok ? [] : [`${result.name}: ${result.detail}`]));

describe("the shared runtime on Hermes", () => {
  test("hermesc compiles Effect 4, the protocol and the client runtime", async () => {
    const { compiled } = await run;

    expect(compiled.output).toBe("");
    expect(compiled.ok).toBe(true);
  }, 120_000);

  test("every self-check passes on Bun, so a failure on Hermes is the engine's", async () => {
    expect(failures(await runSelfCheck())).toEqual([]);
  });
});
