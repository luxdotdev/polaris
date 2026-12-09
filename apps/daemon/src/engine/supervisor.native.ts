import { harnessTriggered, type SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { activeAdmissionAttempt } from "../constellation/liveness/resume.ts";
import type { HarnessEvent } from "../harness/HarnessDriver.ts";
import { withNativeWorkerAdmission } from "../resources/workerAdmission.ts";
import { workingTurn } from "../store/model.ts";
import type { EngineRuntime, EventSource } from "./runtime.ts";
import type { HarnessTurnAliases } from "./supervisor.aliases.ts";

/** Only the reporting Harness can interrupt this run; it may no longer be in the live map. */
export const nativeTurnStarted = (
  rt: EngineRuntime["Service"],
  aliases: HarnessTurnAliases<EventSource>,
  sessionId: SessionId,
  entry: EventSource,
  event: Extract<HarnessEvent, { _tag: "TurnStarted" }>,
  at: string
) => {
  const stop =
    entry.session?.interrupt.pipe(
      Effect.catch((error) =>
        Effect.logWarning("Stopping a native Turn without worker admission failed", error)
      )
    ) ?? Effect.void;

  return withNativeWorkerAdmission(
    rt.store,
    sessionId,
    (pinned) =>
      Effect.gen(function* () {
        const result = yield* rt.signalWith(
          sessionId,
          (record, model, assignedAttemptId) => {
            const pin = record?.session.state === "limited" ? pinned() : null;

            return {
              type: "harness.turnStarted",
              turnId: event.turnId,
              prompt: event.prompt ?? "",
              trigger: event.trigger ?? null,
              pinnedAttemptId: activeAdmissionAttempt(model, sessionId, pin, "native"),
              assignedAttemptId,
              at,
            };
          },
          { readTurnAssignment: true }
        );

        if (result.effects.includes("interruptNativeTurn")) return yield* stop;
        const record = "model" in result ? result.model.sessions.get(sessionId) : undefined;
        const working = record && workingTurn(record);

        // A user command committed before this native start: correlate the merged run.
        if (
          harnessTriggered(event.trigger) &&
          working !== undefined &&
          working.id !== event.turnId
        ) {
          aliases.set(entry, event.turnId, working.id);
        }

        yield* rt.cancelIdle(sessionId);
      }),
    stop
  );
};
