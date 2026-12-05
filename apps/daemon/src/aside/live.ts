import { Effect } from "effect";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { connectStdio } from "../harness/codex/RpcConnection.ts";
import { codexStructured } from "../inline/codex.ts";
import { harnessBinary } from "../inline/live.ts";
import { claudeAside } from "./claude.ts";
import type { AsideRunner } from "./runner.ts";

/** The real runners: Claude Code in print mode, Codex on a private app-server's ephemeral thread. */
export const liveAside: AsideRunner = Effect.fn("aside.live")(
  function* (harness, job, cwd, progress) {
    const binary = harnessBinary(harness);

    if (!binary)
      return yield* new HarnessError({ harness, message: `${harness} was not found on PATH` });

    return harness === "claude"
      ? yield* claudeAside(binary, job, cwd, progress)
      : yield* codexStructured(connectStdio(binary), job, cwd, progress);
  }
);
