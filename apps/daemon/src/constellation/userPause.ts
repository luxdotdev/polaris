/** Who may end a pause (V-413, V-520): the user ends any, a Lead only one recorded as its own. */
import type { ConstellationCommand, Constellation } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import { finding, refusal } from "./decision.ts";

/** Why `binding` may not end this Constellation's pause; null when it isn't paused or it may. */
export const userPauseRefusal = (
  { name, state, pausedBy }: Constellation,
  binding: ConstellationBinding
) =>
  state !== "paused" || binding.kind === "user" || pausedBy === "lead"
    ? null
    : {
        code: "E-AUTHORITY",
        message:
          pausedBy === "user"
            ? `The user paused Constellation "${name}": only the user can resume it`
            : `Constellation "${name}" was paused before Polaris recorded who paused it: only the user can resume it`,
        fix: "Leave it paused; ask the user to resume it from the Constellation view if work must go on.",
      };

/** Work like Dispatch waits through a Lead's own pause too; the user can review directly. */
export const sendBackPauseRefusal = (
  graph: Constellation,
  binding: ConstellationBinding,
  command: ConstellationCommand
) =>
  graph.state === "paused" &&
  binding.kind !== "user" &&
  Predicate.isTagged(command, "Review") &&
  Predicate.isTagged(command.action, "SendBack")
    ? (userPauseRefusal(graph, binding) ?? {
        code: "E-STATE",
        message: "Cannot SendBack a paused Constellation",
        fix: "Resume the Constellation before sending the Attempt back.",
      })
    : null;

/** Read a Dispatch or paused SendBack receipt without preparing a second worker. */
export const replayPreparedCommand = Effect.fnUntraced(function* <E>(
  record: ConstellationRecord | undefined,
  binding: ConstellationBinding,
  command: ConstellationCommand,
  hasReceipt: Effect.Effect<boolean, E>
) {
  const paused = record === undefined ? null : sendBackPauseRefusal(record.graph, binding, command);

  if (paused === null && !Predicate.isTagged(command, "Dispatch")) return false;
  const replay = yield* hasReceipt.pipe(Effect.orElseSucceed(() => false));

  if (paused === null || replay) return replay;

  return yield* refusal(record, [finding(paused.code, paused.message, paused.fix)]);
});
