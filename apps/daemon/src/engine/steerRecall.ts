/**
 * `RecallSteer` (ENG-1135): what became of a steer the user took back. It commits nothing, so
 * `dispatch` waits for this answer; a steer held behind a shell command is the Engine's to drop.
 */
import type { CommandId, SessionId, SteerRecall } from "@polaris/protocol";
import { Effect } from "effect";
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
export const recallSteer = (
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
