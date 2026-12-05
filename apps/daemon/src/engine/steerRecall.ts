/**
 * `RecallSteer` (ENG-1135): what became of a steer the user took back. It commits nothing, so
 * `dispatch` waits for this answer; a steer held behind a shell command is the Engine's to drop.
 */
import type { CommandId, SessionId, SteerRecall } from "@polaris/protocol";
import { type Duration, Effect, Fiber } from "effect";
import type { EngineRuntime } from "./runtime.ts";

/** Recent answers, for a `RecallSteer` retried under the same `commandId`. */
const REMEMBERED = 256;

export class RecallAnswers {
  private readonly answers = new Map<CommandId, SteerRecall>();

  get(commandId: CommandId) {
    return this.answers.get(commandId);
  }

  set(commandId: CommandId, recall: SteerRecall) {
    this.answers.set(commandId, recall);
    const oldest = this.answers.keys().next();

    if (this.answers.size > REMEMBERED && oldest.done !== true) this.answers.delete(oldest.value);
  }
}

/** Run under the session's reactor lock, so the steer it names has reached the Harness. */
const recallSteer = (
  rt: EngineRuntime["Service"],
  sessionId: SessionId,
  steerId: CommandId
): Effect.Effect<SteerRecall> =>
  Effect.suspend(() => {
    const held = rt.shellJobs.get(sessionId)?.steers;
    const at = held?.findIndex((steer) => steer.id === steerId) ?? -1;

    if (held !== undefined && at !== -1) {
      held.splice(at, 1);

      return Effect.succeed<SteerRecall>("withdrawn");
    }

    const recall = rt.live.get(sessionId)?.session.recallSteer;

    // A Harness that can't take a steer back has it for good, as does one that fails to.
    return recall === undefined
      ? Effect.succeed<SteerRecall>("taken-in")
      : recall(steerId).pipe(
          Effect.map((withdrawn): SteerRecall => (withdrawn ? "withdrawn" : "taken-in")),
          Effect.catchTag("HarnessError", (error) =>
            Effect.logWarning(`recalling a steer failed: ${error.message}`).pipe(
              Effect.as<SteerRecall>("taken-in")
            )
          )
        );
  });

/** How long a recall may wait on the Steer, the session's lock and the Harness together. */
const DEFAULT_RECALL_TIMEOUT: Duration.Input = "3 seconds";

/**
 * The recall, bounded: behind the Steer's own reaction (`steer`, while it still runs) and under
 * the session's reactor lock. Out of time, it lets go of the lock and answers taken-in.
 */
export const recallWithin = (
  rt: EngineRuntime["Service"],
  steer: Fiber.Fiber<void> | undefined,
  command: { readonly sessionId: SessionId; readonly steerId: CommandId }
): Effect.Effect<SteerRecall> =>
  Effect.gen(function* () {
    // Only once its reaction ran does the Harness know the steer the recall names.
    if (steer !== undefined) yield* Fiber.await(steer);

    return yield* rt.serially(command.sessionId)(
      recallSteer(rt, command.sessionId, command.steerId)
    );
  }).pipe(
    Effect.timeoutOrElse({
      duration: rt.config.steerRecallTimeout ?? DEFAULT_RECALL_TIMEOUT,
      orElse: () =>
        Effect.logWarning("recalling a steer took too long; it counts as taken in").pipe(
          Effect.as<SteerRecall>("taken-in")
        ),
    })
  );
