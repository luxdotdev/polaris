import { Effect } from "effect";
import { connectProcess } from "../harness/codex/RpcConnection.ts";
import { harnessEnv } from "../harness/environment.ts";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { codexStructured } from "../inline/codex.ts";
import { harnessBinary } from "../inline/live.ts";
import { claudeAside } from "./claude.ts";
import { ownedChild } from "./process.ts";
import type { AsideRunner } from "./runner.ts";

/** Codex on a private app-server this runner owns: its process group ends with the scope. */
const codexAside: AsideRunner = Effect.fn("aside.codex")(function* (_, job, cwd, progress, alive) {
  const binary = harnessBinary("codex");

  if (!binary)
    return yield* new HarnessError({ harness: "codex", message: "codex was not found on PATH" });

  const proc = yield* ownedChild([binary, "app-server"], {
    cwd,
    env: harnessEnv(),
    harness: "codex",
  });

  return yield* codexStructured(connectProcess(proc), job, cwd, progress, alive);
});

/** The real runners: Claude Code in print mode, Codex on a private app-server's ephemeral thread. */
export const liveAside: AsideRunner = Effect.fn("aside.live")(
  function* (harness, job, cwd, progress, alive) {
    if (harness === "codex") return yield* codexAside(harness, job, cwd, progress, alive);
    const binary = harnessBinary(harness);

    if (!binary)
      return yield* new HarnessError({ harness, message: `${harness} was not found on PATH` });

    return yield* claudeAside(binary, job, cwd, progress, alive);
  }
);
