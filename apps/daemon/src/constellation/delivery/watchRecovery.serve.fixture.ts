import type { TurnId } from "@polaris/protocol";
import { Effect } from "effect";
import { BenchTurnSent } from "../../harness/bench/BenchDriver.ts";
import { normalizeWindowsEnv } from "../../platform/processes.ts";
import { DeliveryObserved } from "./index.ts";

normalizeWindowsEnv();

const { runServe, serveProgram } = await import("../../transport/serve.ts");

const sends: TurnId[] = [];

let reported = false;

runServe(
  serveProgram.pipe(
    Effect.provideService(BenchTurnSent, (turnId) => sends.push(turnId)),
    Effect.provideService(DeliveryObserved, () =>
      Effect.sync(() => {
        // The first observation follows listening and the startup delivery flush.
        if (reported) return;
        reported = true;
        process.send?.({ recoverySentTurns: sends });
      })
    )
  )
);
