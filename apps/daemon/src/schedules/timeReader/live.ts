import { Effect } from "effect";
import { HarnessError } from "../../harness/HarnessDriver.ts";
import { connectStdio } from "../../harness/codex/RpcConnection.ts";
import { claudeStructured } from "../../inline/claude.ts";
import { codexStructured } from "../../inline/codex.ts";
import { harnessBinary } from "../../inline/live.ts";
import type { TimeBackend } from "./backend.ts";
import { decodeTimeOutput } from "./prompt.ts";

const quiet = () => Effect.void;

/** Claude Code's structured output, or Codex's final text, decoded as an answer. */
export const liveTime: TimeBackend = Effect.fn("schedules.timeReader.live")(
  function* (harness, job, cwd) {
    const binary = harnessBinary(harness);

    if (!binary)
      return yield* new HarnessError({ harness, message: `${harness} was not found on PATH` });

    return decodeTimeOutput(
      harness === "claude"
        ? yield* claudeStructured(binary, job, cwd, quiet)
        : yield* codexStructured(connectStdio(binary), job, cwd, quiet)
    );
  }
);
